"""Shared configuration for the hardware fixtures and UI checks."""

import argparse
from dataclasses import dataclass

KEYBOARD_BUS = 'org.gnome.SettingsDaemon.Power'
KEYBOARD_PATH = '/org/gnome/SettingsDaemon/Power'
KEYBOARD_INTERFACE = KEYBOARD_BUS + '.Keyboard'


@dataclass(frozen=True)
class Profile:
    charge: int
    network: str | None
    power_mode: str | None
    keyboard_steps: int = 0
    keyboard_brightness: int = 0


PROFILES = {
    'laptop': Profile(64, 'wifi', 'balanced'),
    'laptop-kbd': Profile(64, 'wifi', 'balanced', keyboard_steps=3, keyboard_brightness=50),
    'laptop-kbd-onoff': Profile(64, 'wifi', 'balanced', keyboard_steps=2, keyboard_brightness=100),
    'laptop-low': Profile(7, 'wifi', 'power-saver'),
    'desktop': Profile(0, 'ethernet', 'balanced'),
    'desktop-gaming': Profile(0, 'ethernet', 'balanced', keyboard_steps=10, keyboard_brightness=40),
    'desktop-offline': Profile(0, 'offline', 'balanced'),
    'bare': Profile(0, None, None),
}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='List hardware profiles, or validate a profile name.')
    parser.add_argument('profile', nargs='?', choices=PROFILES)
    if parser.parse_args().profile is None:
        print('\n'.join(PROFILES))
