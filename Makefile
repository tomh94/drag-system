RPI_HOTSPOT = pi@192.168.4.1
RPI_DEV     = pi@192.168.54.63
RPI         = $(RPI_HOTSPOT)
RPI_DIR     = ~/senzor_hub
# ---- nasazení ----

deploy:
	rsync -avz \
		--exclude='.git' \
		--exclude='__pycache__' \
		--exclude='*.pyc' \
		--exclude='.env' \
		--exclude='config/calibration.json' \
		--exclude='sensor_hub' \
		--exclude='.idea' \
		--exclude='.venv' \
		./ $(RPI):$(RPI_DIR)/

# ---- vzdálená instalace ----

install: deploy
	ssh $(RPI) "cd $(RPI_DIR) && bash scripts/install.sh"

# ---- správa service ----

start:
	ssh $(RPI) "sudo systemctl start senzor_hub"

stop:
	ssh $(RPI) "sudo systemctl stop senzor_hub"

restart:
	ssh $(RPI) "sudo systemctl restart senzor_hub"

logs:
	ssh $(RPI) "journalctl -u senzor_hub -f"

status:
	ssh $(RPI) "systemctl status senzor_hub"

# ---- přepínání sítě (pro deploy při vývoji) ----

# Přepne RPi na hotspot (dragwifi) — pro produkci
hotspot:
	ssh $(RPI_DEV) "sudo nmcli con down VHByt; sudo nmcli con up Hotspot"

# Přepne RPi zpět na VHByt — pro vývoj/deploy
wifi:
	@echo "Připoj Mac na VHByt, pak spusť: make deploy"
	ssh $(RPI_HOTSPOT) "sudo nmcli con down Hotspot; sudo nmcli con up VHByt"

# ---- lokální vývoj ----

install-dev:
	pip install -r requirements-dev.txt

run-mock:
	MOCK_SENSOR=1 python3 main.py

.PHONY: deploy install install-dev start stop restart logs status run-mock hotspot wifi
