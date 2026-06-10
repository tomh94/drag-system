#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/ioctl.h>
#include <linux/i2c-dev.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <pthread.h>

#define VL53L1X_ADDR 0x29
#define HTTP_PORT 8080
#define I2C_BUS "/dev/i2c-1"

static int i2c_fd = -1;
static volatile uint16_t g_distance_mm = 0;
static pthread_mutex_t g_mutex = PTHREAD_MUTEX_INITIALIZER;
static volatile int running = 1;

static int i2c_write_reg(int fd, uint16_t reg, uint8_t *data, int len) {
    uint8_t *buf = malloc(len + 2);
    buf[0] = (reg >> 8) & 0xFF;
    buf[1] = reg & 0xFF;
    memcpy(buf + 2, data, len);
    int r = write(fd, buf, len + 2);
    free(buf);
    return r;
}

static int i2c_read_reg(int fd, uint16_t reg, uint8_t *data, int len) {
    uint8_t addr[2] = {(reg >> 8) & 0xFF, reg & 0xFF};
    if (write(fd, addr, 2) != 2) return -1;
    return read(fd, data, len);
}

static void i2c_write_byte(int fd, uint16_t reg, uint8_t val) {
    i2c_write_reg(fd, reg, &val, 1);
}

static uint8_t i2c_read_byte(int fd, uint16_t reg) {
    uint8_t val = 0;
    i2c_read_reg(fd, reg, &val, 1);
    return val;
}

static const uint8_t VL53L1X_DEFAULT_CONFIG[91] = {
    0x00,0x00,0x00,0x01,0x02,0x00,0x02,0x08,
    0x00,0x08,0x10,0x01,0x01,0x00,0x00,0x00,
    0x00,0xff,0x00,0x0F,0x00,0x00,0x00,0x00,
    0x00,0x20,0x0b,0x00,0x00,0x02,0x0a,0x21,
    0x00,0x00,0x05,0x00,0x00,0x00,0x00,0xc8,
    0x00,0x00,0x38,0xff,0x01,0x00,0x08,0x00,
    0x00,0x01,0xdb,0x0f,0x01,0xf1,0x0d,0x01,
    0x68,0x00,0x80,0x08,0xb8,0x00,0x00,0x00,
    0x00,0x0f,0x89,0x00,0x00,0x00,0x00,0x00,
    0x00,0x00,0x01,0x0f,0x0d,0x0e,0x0e,0x00,
    0x00,0x02,0xc7,0xff,0x9B,0x00,0x00,0x00,
    0x01,0x00,0x00
};

static int vl53l1x_init(int fd) {
    usleep(100000);
    i2c_write_reg(fd, 0x002D, (uint8_t*)VL53L1X_DEFAULT_CONFIG, 91);
    i2c_write_byte(fd, 0x0087, 0x40);
    usleep(200000);
    return 0;
}

static uint16_t vl53l1x_read(int fd) {
    int timeout = 500;
    while (!(i2c_read_byte(fd, 0x0089) & 0x01) && timeout-- > 0)
        usleep(10000);

    if (timeout <= 0) {
        i2c_write_byte(fd, 0x0087, 0x00);
        usleep(50000);
        i2c_write_byte(fd, 0x0087, 0x40);
        usleep(200000);
        return g_distance_mm;
    }

    uint8_t buf[2];
    i2c_read_reg(fd, 0x0096, buf, 2);
    uint16_t dist = ((uint16_t)buf[0] << 8) | buf[1];
    i2c_write_byte(fd, 0x0086, 0x01);

    if (dist == 0) return g_distance_mm;
    return dist;
}

static void *sensor_thread(void *arg) {
    while (running) {
        uint16_t d = vl53l1x_read(i2c_fd);
        pthread_mutex_lock(&g_mutex);
        g_distance_mm = d;
        pthread_mutex_unlock(&g_mutex);
        usleep(50000);
    }
    return NULL;
}

static void http_respond(int client_fd, const char *content_type, const char *body) {
    char header[256];
    snprintf(header, sizeof(header),
        "HTTP/1.1 200 OK\r\nContent-Type: %s\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Content-Length: %zu\r\nConnection: close\r\n\r\n",
        content_type, strlen(body));
    write(client_fd, header, strlen(header));
    write(client_fd, body, strlen(body));
}

static void handle_request(int client_fd) {
    char req[512] = {0};
    read(client_fd, req, sizeof(req) - 1);
    pthread_mutex_lock(&g_mutex);
    uint16_t dist = g_distance_mm;
    pthread_mutex_unlock(&g_mutex);

    if (strstr(req, "GET /api/distance")) {
        char json[64];
        snprintf(json, sizeof(json), "{\"distance_mm\":%u}\n", dist);
        http_respond(client_fd, "application/json", json);
    } else {
        const char *html =
            "<!DOCTYPE html><html><head>"
            "<meta charset='utf-8'><meta name='viewport' content='width=device-width'>"
            "<title>Laser</title>"
            "<style>body{font-family:sans-serif;text-align:center;padding:40px;"
            "background:#111;color:#fff}"
            "#dist{font-size:100px;font-weight:bold;color:#e74c3c}</style>"
            "<script>"
            "function u(){fetch('/api/distance').then(r=>r.json())"
            ".then(d=>document.getElementById('dist').innerText=d.distance_mm+' mm')}"
            "setInterval(u,200);u();"
            "</script></head><body>"
            "<h2>VL53L1X</h2><div id='dist'>...</div>"
            "</body></html>";
        http_respond(client_fd, "text/html", html);
    }
    close(client_fd);
}

static void *handle_request_thread(void *arg) {
    int fd = *(int*)arg;
    free(arg);
    handle_request(fd);
    return NULL;
}

int main(void) {
    i2c_fd = open(I2C_BUS, O_RDWR);
    if (i2c_fd < 0) { perror("open i2c"); return 1; }
    if (ioctl(i2c_fd, I2C_SLAVE, VL53L1X_ADDR) < 0) { perror("ioctl"); return 1; }
    if (vl53l1x_init(i2c_fd) < 0) return 1;
    printf("VL53L1X OK\n");

    pthread_t tid;
    pthread_create(&tid, NULL, sensor_thread, NULL);

    int server_fd = socket(AF_INET, SOCK_STREAM, 0);
    int opt = 1;
    setsockopt(server_fd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
    struct sockaddr_in addr = {
        .sin_family = AF_INET,
        .sin_addr.s_addr = INADDR_ANY,
        .sin_port = htons(HTTP_PORT)
    };
    bind(server_fd, (struct sockaddr*)&addr, sizeof(addr));
    listen(server_fd, 10);
    printf("Server na http://192.168.4.1:%d\n", HTTP_PORT);

    while (running) {
        int client = accept(server_fd, NULL, NULL);
        if (client < 0) continue;
        pthread_t t;
        int *fd = malloc(sizeof(int));
        *fd = client;
        pthread_create(&t, NULL, (void*(*)(void*))handle_request_thread, fd);
        pthread_detach(t);
    }
    close(server_fd);
    close(i2c_fd);
    return 0;
}
