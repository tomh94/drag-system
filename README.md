# Senzor Hub — dokumentace

## Co to je

Hloubkoměr a naklonoměr pro stavební práce. Ultrazvukový senzor HC-SR04 je přimontován ve fixní výšce nad zemí a měří vzdálenost dolů. Po kalibraci na rovném povrchu (senzor si zapamatuje referenční výšku) systém počítá, jak hluboko je výkop. Gyroskop MPU6050 měří náklon zařízení (pitch/roll) a zobrazuje ho na falešném horizontu.

Zobrazení běží jako webová stránka přístupná z telefonu nebo tabletu přes hotspot přímo na Raspberry Pi.

---

## Hardware

| Komponenta | Popis |
|---|---|
| Raspberry Pi 4 | Hlavní počítač, spouští server |
| HC-SR04 | Ultrazvukový senzor vzdálenosti (GPIO: TRIG→pin 23, ECHO→pin 24, VCC→5V, GND→GND) |
| MPU6050 (GY-521) | Gyroskop + akcelerometr (I2C, adresa 0x68, sběrnice 1: SDA→pin 3, SCL→pin 5, VCC→3.3V, GND→GND) |

---

## Struktura projektu

```
senzor_hub/
├── main.py                    # vstupní bod (spouští uvicorn)
├── requirements.txt           # Python závislosti
├── Makefile                   # zkratky pro deploy/start/stop/logs
│
├── config/
│   ├── settings.py            # konfigurace (env proměnné nebo .env soubor)
│   └── calibration.json       # persistovaná kalibrační hodnota (vzniká za běhu)
│
├── sensors/
│   ├── ultrasonicsensor.py    # driver HC-SR04 (gpiozero) + MockLaserSensor
│   ├── gyro.py                # driver MPU6050 (smbus2) + MockGyroSensor
│   ├── i2c_bus.py             # sdílená I2C sběrnice (singleton)
│   └── manager.py             # sampling smyčka, kalibrace, fan-out do front
│
├── server/
│   ├── app.py                 # FastAPI aplikace, lifespan, WS endpoint
│   ├── routes.py              # REST API + captive portal endpointy
│   └── websocket.py           # WebSocket pump (queue → klient)
│
├── web/
│   ├── index.html             # dashboard
│   ├── css/style.css          # tmavý theme
│   ├── js/chart.min.js        # Chart.js (bundlovaný lokálně, RPi nemá internet)
│   ├── js/charts.js           # inicializace grafu, pushChartPoint()
│   └── js/dashboard.js        # WebSocket klient, updateUI(), tlačítko Kalibrovat
│
├── systemd/
│   ├── senzor_hub.service          # hlavní service (autostart)
│   ├── captive-portal-nat.service  # NAT pravidla pro captive portal
│   └── hotspot-watchdog.service    # sleduje stav hotspotu a restartuje při pádu
│
└── scripts/
    ├── install.sh             # vytvoří .venv, nainstaluje závislosti, zaregistruje service
    ├── setup_hotspot.sh       # nakonfiguruje hotspot (nmcli + dnsmasq)
    └── start.sh               # spouší main.py přes .venv/bin/python
```

---

## Architektura (jak to funguje)

```
uvicorn (asyncio event loop)
  │
  ├── startup: SensorManager.start()
  │     ├── sensor.start()          — inicializace HC-SR04 přes gpiozero
  │     ├── gyro.start()            — inicializace MPU6050 přes smbus2
  │     ├── load_calibration()      — načte reference_mm z calibration.json (pokud existuje)
  │     ├── asyncio.create_task(_sampling_loop)
  │     └── asyncio.create_task(_gyro_loop)
  │
  ├── _sampling_loop  [běží 10× za sekundu]
  │     ├── čte vzdálenost přes gpiozero.DistanceSensor (asyncio.to_thread)
  │     ├── připojí aktuální snapshot gyra (pitch, roll, accel_mag)
  │     ├── vypočítá depth_mm = max(0, reference_mm − distance_mm)
  │     └── broadcast do všech subscriber front (asyncio.Queue)
  │
  ├── _gyro_loop  [běží 5× za sekundu]
  │     ├── čte 14 bajtů z MPU6050 (asyncio.to_thread)
  │     ├── vypočítá pitch/roll z akcelerometru (atan2)
  │     └── ukládá snapshot do self._gyro_snapshot
  │
  ├── GET  /ws  — WebSocket
  │     ├── subscribe() — dostane vlastní Queue
  │     ├── pump smyčka: čte z Queue → ws.send_json()
  │     └── finally: unsubscribe()
  │
  ├── GET  /api/health
  ├── GET  /api/distance
  ├── GET  /api/calibrate
  ├── POST /api/calibrate
  │
  └── GET  /*  — StaticFiles (web/) — dashboard
```

### Proč asyncio.to_thread pro senzory

Jak gpiozero (HC-SR04), tak smbus2 (MPU6050) jsou blokující. Volat je přímo v asyncio smyčce by zmrazilo celý server. Proto každé čtení jde přes `asyncio.to_thread()`, který práci předá do threadpoolu a uvolní event loop.

### Proč lokální Chart.js

RPi v terénu nemá přístup k internetu. CDN verze Chart.js by se nenačetla. Soubor `web/js/chart.min.js` (~205 kB) je součástí repozitáře.

---

## Senzory (sensors/)

### HC-SR04 driver (sensors/ultrasonicsensor.py)

Používá `gpiozero.DistanceSensor` — žádná přímá práce s GPIO, knihovna se stará o timing pulzů. Platný rozsah měření je 20–4000 mm; hodnoty mimo rozsah se ignorují a vrátí se poslední platné čtení.

`MockLaserSensor` (při `MOCK_SENSOR=1`) generuje sinusový signál 150–230 mm se šumem — pro vývoj na Macu bez RPi.

### MPU6050 driver (sensors/gyro.py)

Přímý přístup k registrům přes `smbus2`. Čte 14 bajtů najednou (accel XYZ, teplota, gyro XYZ) z registru `0x3B`. Pitch a roll se počítají z akcelerometru přes `atan2`. Po 3 po sobě jdoucích chybách se pokusí o reinicializaci s exponenciálním zpožďováním (0,5s → 1s → 2s → max 4s).

`MockGyroSensor` (při `MOCK_SENSOR=1`) generuje sinusový pitch a roll se šumem.

---

## Kalibrace

Kalibrace = uložení referenční vzdálenosti (vzdálenost senzoru od rovného povrchu).

**Postup:**
1. Polož senzor do polohy, ve které bude měřit (nebo přidrž nad rovnou zemí)
2. Stiskni tlačítko **Nastavit referenci** v dashboardu, nebo:
   ```bash
   curl -X POST http://192.168.4.1:8080/api/calibrate
   ```
3. Systém si vezme aktuální `distance_mm` jako referenci a uloží ji do `config/calibration.json`

Po kalibraci se hloubka počítá jako:
```
depth_mm = max(0, reference_mm − distance_mm)
```

Když senzor bude blíž k zemi (výkop), `distance_mm` klesne → `depth_mm` roste.

Kalibrace přežije restart — soubor `calibration.json` se načte při startu. Soubor je vyloučen z `rsync` deploye (aby se nepřepsal při aktualizaci kódu).

---

## REST API

| Metoda | Endpoint | Popis |
|---|---|---|
| GET | `/api/health` | `{"status": "ok", "sensor_ok": true/false}` |
| GET | `/api/distance` | Aktuální měření (stejný formát jako WS zpráva) |
| GET | `/api/calibrate` | `{"reference_mm": 523, "calibrated": true}` |
| POST | `/api/calibrate` | Nastav referenci. Body: `{}` (vezme aktuální měření) nebo `{"reference_mm": 523}` |

### Formát WebSocket zprávy

Server posílá JSON každých 100 ms (10 Hz):

```json
{
  "ts": 1715000000.1,
  "distance_mm": 523,
  "depth_mm": 45,
  "reference_mm": 478,
  "calibrated": true,
  "sensor_ok": true,
  "pitch_deg": 2.3,
  "roll_deg": -1.1,
  "accel_mag": 9.82,
  "gyro_ok": true
}
```

| Pole | Typ | Popis |
|---|---|---|
| `ts` | float | Unix timestamp (sekundy) |
| `distance_mm` | int | Naměřená vzdálenost od senzoru |
| `depth_mm` | int | Hloubka výkopu (0 pokud není kalibrováno) |
| `reference_mm` | int\|null | Referenční vzdálenost (null = nekalibrováno) |
| `calibrated` | bool | Zda je reference nastavena |
| `sensor_ok` | bool | Zda HC-SR04 komunikuje bez chyb |
| `pitch_deg` | float\|null | Náklon dopředu/dozadu ve stupních (null = gyro není ok) |
| `roll_deg` | float\|null | Náklon doleva/doprava ve stupních (null = gyro není ok) |
| `accel_mag` | float\|null | Velikost vektoru zrychlení v m/s² |
| `gyro_ok` | bool | Zda MPU6050 komunikuje bez chyb |

---

## Konfigurace

Vše se nastavuje přes proměnné prostředí nebo soubor `.env` v kořeni projektu.

| Proměnná | Výchozí | Popis |
|---|---|---|
| `I2C_BUS` | `1` | Číslo I2C sběrnice (pro MPU6050) |
| `I2C_ADDRESS` | `0x29` | Rezervováno (historicky VL53L1X, nyní nevyužito) |
| `GYRO_ADDRESS` | `0x68` | I2C adresa MPU6050 |
| `TRIG_PIN` | `23` | GPIO pin TRIG pro HC-SR04 |
| `ECHO_PIN` | `24` | GPIO pin ECHO pro HC-SR04 |
| `SAMPLE_RATE_HZ` | `10.0` | Frekvence vzorkování vzdálenosti |
| `SERVER_PORT` | `8080` | Port HTTP serveru |
| `MOCK_SENSOR` | `0` | `1` = simulovaný senzor (vývoj bez hardware) |
| `CALIBRATION_FILE` | `config/calibration.json` | Cesta k souboru s kalibrací |

---

## Instalace a nasazení

### Poprvé (první nasazení na RPi)

```bash
# Z Macu — synchronizuje soubory a nainstaluje vše
make install
```

`install` = `deploy` + spuštění `scripts/install.sh` na RPi, které:
1. Vytvoří Python virtualenv v `.venv/`
2. Nainstaluje závislosti z `requirements.txt` (`fastapi`, `uvicorn`, `smbus2`, `gpiozero`)
3. Zaregistruje a povolí systemd service

### Běžný deploy (aktualizace kódu)

```bash
make deploy && make restart
```

### Správa service

```bash
make start      # spustí service
make stop       # zastaví service
make restart    # restartuje service
make logs       # sleduje logy v reálném čase
make status     # stav service
make hotspot    # přepne RPi na hotspot (produkce)
make wifi       # přepne RPi zpět na wifi (vývoj/deploy)
```

---

## Lokální vývoj (Mac, bez RPi)

```bash
# Spuštění s mock senzorem
make run-mock
# nebo
MOCK_SENSOR=1 python3 main.py
```

Dashboard je dostupný na `http://localhost:8080`. Mock senzor generuje sinusový průběh 150–230 mm.

---

## systemd service

Soubor `systemd/senzor_hub.service` konfiguruje automatický start po bootu.

Důležité parametry:
- `User=pi` — běží jako uživatel `pi` (ne root)
- `WorkingDirectory=/home/pi/senzor_hub` — pracovní adresář (nutné pro relativní cesty k `web/`, `config/`)
- `Restart=on-failure` + `RestartSec=5` — automatický restart při pádu (max 40× za hodinu)
- `Environment=MOCK_SENSOR=0` — produkční mode

---

## Potenciální problémy a řešení

### HC-SR04 vrací pořád stejnou hodnotu / 0

Příčina: špatné GPIO piny nebo problém s napájením (HC-SR04 potřebuje 5V).  
Řešení: ověř `TRIG_PIN` a `ECHO_PIN` v `.env`, zkontroluj zapojení.

### Gyro nejde (MPU6050 nenalezen)

Příčina: špatná adresa nebo problém na I2C sběrnici.  
Řešení: `ssh pi@... "i2cdetect -y 1"` — čip musí být vidět na `0x68`. Systém funguje i bez gyra, jen `pitch_deg`/`roll_deg` budou `null`.

### I2C chyba — Remote I/O error (errno 121)

Příčina: přerušené spojení na I2C sběrnici (špatný kontakt, délka kabelů).  
Řešení: driver gyra to zaznamená do logu, po 3 po sobě jdoucích chybách se pokusí o reinicializaci s exponenciálním zpožďováním.

### Service se nespouští

```bash
make logs       # zkontroluj chybové hlášky
make status     # zkontroluj stav
ssh pi@192.168.4.1 "i2cdetect -y 1"  # ověř MPU6050 na 0x68
```

### Dashboard se nezobrazuje / nejdou JS soubory

Zkontroluj, že v `server/app.py` je `StaticFiles` mount **za** `include_router` a WebSocket endpointem — jinak catch-all přebije API routy.

### Kalibrace se po restartu ztratí

Zkontroluj, že `config/calibration.json` existuje a má správný formát: `{"reference_mm": 523}`.  
Soubor je záměrně vyloučen z deploye (`.rsync` exclude), aby ho aktualizace kódu nepřepsala.
