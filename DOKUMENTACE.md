# Senzor Hub — dokumentace

## Co to je

Hloubkoměr pro stavební práce. Laser VL53L1X je přimontován ve fixní výšce nad zemí a měří vzdálenost dolů. Po kalibraci na rovném povrchu (senzor si zapamatuje referenční výšku) systém počítá, jak hluboko je výkop.

Zobrazení běží jako webová stránka přístupná z telefonu nebo tabletu přes hotspot přímo na Raspberry Pi.

---

## Hardware

| Komponenta | Popis |
|---|---|
| Raspberry Pi 4 | Hlavní počítač, spouští server |
| VL53L1X | ToF laserový senzor (I2C, adresa 0x29, sběrnice 1) |
| — | Senzor připojen na GPIO piny RPi: SDA→pin 3, SCL→pin 5, VCC→3.3V, GND→GND |

Senzor pracuje v **módu 1 (short range)** — maximální dosah ~1,3 m, ale přesnější a rychlejší. Pro výkopy do 20–30 cm je to optimální volba.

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
│   ├── laser.py               # driver VL53L1X (smbus2) + MockLaserSensor
│   ├── manager.py             # sampling smyčka, kalibrace, fan-out do front
│   └── gyro.py                # placeholder pro MPU6050 (zatím prázdný)
│
├── server/
│   ├── app.py                 # FastAPI aplikace, lifespan, WS endpoint
│   ├── routes.py              # REST API (/api/health, /distance, /calibrate)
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
│   └── senzor_hub.service     # systemd jednotka pro autostart
│
└── scripts/
    ├── install.sh             # vytvoří .venv, nainstaluje závislosti, zaregistruje service
    └── start.sh               # spouší main.py přes .venv/bin/python
```

---

## Architektura (jak to funguje)

```
uvicorn (asyncio event loop)
  │
  ├── startup: SensorManager.start()
  │     ├── sensor.start()          — inicializace I2C, zápis 91B config do VL53L1X
  │     ├── load_calibration()      — načte reference_mm z calibration.json (pokud existuje)
  │     └── asyncio.create_task(_sampling_loop)
  │
  ├── _sampling_loop  [běží 10× za sekundu]
  │     ├── čeká na data_ready příznak senzoru
  │     ├── přečte vzdálenost (register 0x0096, big-endian uint16)
  │     ├── vymaže přerušení (register 0x0086 ← 0x01)
  │     ├── vypočítá depth_mm = max(0, reference_mm − distance_mm)
  │     └── broadcast do všech subscriber front (asyncio.Queue)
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

### Proč asyncio.to_thread pro I2C

I2C komunikace je blokující (čeká na potvrzení ze senzoru). Volat ji přímo v asyncio smyčce by zmrazilo celý server. Proto každé čtení jde přes `asyncio.to_thread()`, který práci předá do threadpoolu a uvolní event loop.

### Proč lokální Chart.js

RPi v terénu nemá přístup k internetu. CDN verze Chart.js by se nenačetla. Soubor `web/js/chart.min.js` (~205 kB) je součástí repozitáře.

---

## VL53L1X driver (sensors/laser.py)

Přímý přístup k registrům přes `smbus2` — bez C extension knihovny, která způsobovala SIGSEGV.

### Inicializační sekvence

1. Otevře I2C sběrnici (`SMBus(1)`)
2. Zapíše 91bajtový inicializační config na registr `0x002D`
3. Spustí kontinuální měření (`0x40 → 0x0087`)

### Kritický detail — byte[3] konfiguračního bloku

Byte na offsetu 3 (registr `0x0030`, `GPIO_HV_MUX__CTRL`) musí mít hodnotu `0x11`, ne `0x01`.

Bit 4 tohoto registru nastavuje polaritu přerušovacího pinu:
- `0x01` (bit4=0) → aktivní HIGH → přerušení se nikdy správně nedeaktiuje → vzdálenost se zasekne na první naměřené hodnotě
- `0x11` (bit4=1) → aktivní LOW → správná funkce

Chybná hodnota (`0x01`) způsobovala, že senzor vždy vracal 719 mm bez ohledu na skutečnou vzdálenost.

### Čtení vzdálenosti

```
1. Čekej dokud (GPIO__TIO_HV_STATUS & 0x01) == 0  → nové měření hotovo
2. Přečti registr 0x0096 (2 bajty, big-endian) → vzdálenost v mm
3. Zapiš 0x01 → 0x0086  → vymaž přerušení, senzor spustí nové měření
```

### MockLaserSensor

Při `MOCK_SENSOR=1` se místo reálného hardware použije simulovaný senzor, který generuje sinusový signál (150–230 mm) se šumem. Slouží pro vývoj na Macu bez RPi.

---

## Kalibrace

Kalibrace = uložení referenční vzdálenosti (vzdálenost senzoru od rovného povrchu).

**Postup:**
1. Polož senzor do polohy, ve které bude měřit (nebo přidrž nad rovnou zemí)
2. Stiskni tlačítko **Nastavit referenci** v dashboardu, nebo:
   ```bash
   curl -X POST http://192.168.87.1:8080/api/calibrate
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
  "sensor_ok": true
}
```

| Pole | Typ | Popis |
|---|---|---|
| `ts` | float | Unix timestamp (sekundy) |
| `distance_mm` | int | Naměřená vzdálenost od senzoru |
| `depth_mm` | int | Hloubka výkopu (0 pokud není kalibrováno) |
| `reference_mm` | int\|null | Referenční vzdálenost (null = nekalibrováno) |
| `calibrated` | bool | Zda je reference nastavena |
| `sensor_ok` | bool | Zda senzor komunikuje bez chyb |

---

## Konfigurace

Vše se nastavuje přes proměnné prostředí nebo soubor `.env` v kořeni projektu.

| Proměnná | Výchozí | Popis |
|---|---|---|
| `I2C_BUS` | `1` | Číslo I2C sběrnice |
| `I2C_ADDRESS` | `0x29` | I2C adresa senzoru |
| `SAMPLE_RATE_HZ` | `10.0` | Frekvence vzorkování |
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
2. Nainstaluje závislosti z `requirements.txt`
3. Doinstaluje `smbus2` a `vl53l1x` (I2C knihovny)
4. Zaregistruje a povolí systemd service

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

### Senzor vrací pořád stejnou hodnotu

Příčina: špatná inicializace — byte[3] init configu musí být `0x11`.  
Řešení: zkontroluj `sensors/laser.py`, konstanta `_VL53L1X_DEFAULT_CONFIG`, čtvrtý bajt.

### SIGSEGV při startu

Příčina: knihovna `VL53L1X` (Pimoroni) má bug v C extension, který způsobuje SIGSEGV.  
Řešení: driver musí používat `smbus2` (přímý přístup k registrům), **ne** `import VL53L1X`.

### I2C chyba — Remote I/O error (errno 121)

Příčina: přerušené spojení na I2C sběrnici (špatný kontakt, délka kabelů).  
Řešení: driver to zaznamená do logu (`WARNING: I2C chyba #N`), po 3 po sobě jdoucích chybách se pokusí o reinicializaci.

### Service se nespouští

```bash
make logs       # zkontroluj chybové hlášky
make status     # zkontroluj stav
ssh pi@192.168.87.3 "i2cdetect -y 1"  # ověř, že senzor je vidět na 0x29
```

### Dashboard se nezobrazuje / nejdou JS soubory

Zkontroluj, že v `server/app.py` je `StaticFiles` mount **za** `include_router` a WebSocket endpointem — jinak catch-all přebije API routy.

### Kalibrace se po restartu ztratí

Zkontroluj, že `config/calibration.json` existuje a má správný formát: `{"reference_mm": 523}`.  
Soubor je záměrně vyloučen z deploye (`.rsync` exclude), aby ho aktualizace kódu nepřepsala.
