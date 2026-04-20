#!/usr/bin/env bash
set -e

echo "==> Instalace iptables-persistent (pokud chybí)..."
DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent

echo "==> Kopírování NM captive portal config..."
mkdir -p /etc/NetworkManager/dnsmasq-shared.d
cp config/hotspot/dnsmasq-nm.conf /etc/NetworkManager/dnsmasq-shared.d/captive-portal.conf

echo "==> Přesměrování portu 80 → 8080 (captive portal)..."
iptables -t nat -C PREROUTING -p tcp --dport 80 -j REDIRECT --to-port 8080 2>/dev/null \
    || iptables -t nat -A PREROUTING -p tcp --dport 80 -j REDIRECT --to-port 8080

echo "==> Uložení iptables pravidel (přežije reboot)..."
mkdir -p /etc/iptables
netfilter-persistent save

echo "==> Povolení hotspotu při startu..."
nmcli con modify Hotspot connection.autoconnect yes
nmcli con modify Hotspot connection.autoconnect-priority 100
nmcli con modify VHByt connection.autoconnect no

echo "==> Aktivace hotspotu..."
nmcli con down VHByt 2>/dev/null || true
nmcli con up Hotspot

echo "==> Hotovo. Připoj se na Wi-Fi 'dragwifi' a otevři http://192.168.4.1:8080/"
