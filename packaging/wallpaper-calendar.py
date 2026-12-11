"""Compile the stock wallpaper's local schedule into a GNOME slideshow."""

import argparse
from calendar import monthrange
from copy import deepcopy
from datetime import date, datetime, time, timedelta, timezone
from os import environ, fdopen, fsync, replace
from pathlib import Path
from tempfile import mkstemp
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo


def local_timestamp(wall, zone):
    first = int(wall.replace(tzinfo=zone, fold=0).timestamp())
    second = int(wall.replace(tzinfo=zone, fold=1).timestamp())
    # Use the first occurrence of a repeated time. If the time is skipped,
    # find the jump itself so the schedule advances as soon as the clock does.
    if first <= second:
        return first
    while first - second > 1:
        middle = (first + second) // 2
        if datetime.fromtimestamp(middle, zone).replace(tzinfo=None) < wall:
            second = middle
        else:
            first = middle
    return first


def absolute_image_paths(image):
    if image is None:
        return False
    return all(Path((entry.text or '').strip()).is_absolute()
               for entry in image.findall('size') or [image])


def render(template, zone, today):
    daily = ET.parse(template).getroot()
    if daily.tag != 'background':
        raise ValueError(f'{template.name} must be a GNOME slideshow')
    anchor = daily.find('starttime')
    opening = time(*(int(anchor.findtext(field)) for field in ('hour', 'minute', 'second')))
    phases = []
    elapsed = 0
    for slide in daily:
        if slide.tag in ('transition', 'static'):
            duration = float(slide.findtext('duration'))
            images = ('from', 'to') if slide.tag == 'transition' else ('file',)
            if not duration.is_integer() or duration <= 0 or any(
                    not absolute_image_paths(slide.find(image)) for image in images):
                raise ValueError(f'{template.name} slides need positive whole seconds and absolute image paths')
            elapsed += int(duration)
            phases.append((slide, timedelta(seconds=elapsed)))
    if elapsed != 86400:
        raise ValueError(f'{template.name} must have a 24-hour wall-clock schedule')

    # Include the phase before today's first fade. Use an unambiguous anchor
    # so GNOME's mktime and the renderer agree.
    start = datetime.combine(today - timedelta(days=1), opening)
    while start.replace(tzinfo=zone, fold=0).utcoffset() != start.replace(tzinfo=zone, fold=1).utcoffset():
        start -= timedelta(days=1)

    cursor = local_timestamp(start, zone)
    show = ET.Element('background')
    # GNOME reads the start fields in whatever zone it runs in. Andromeda uses
    # this instant to tell which edition of the calendar GNOME has loaded.
    show.append(ET.Comment(f' andromeda-calendar start={cursor} '))
    starttime = ET.SubElement(show, 'starttime')
    for field in ('year', 'month', 'day', 'hour', 'minute', 'second'):
        ET.SubElement(starttime, field).text = str(getattr(start, field))

    # A rolling 13 months covers the next two seasonal clock changes.
    year, month = divmod(today.year * 12 + today.month - 1 + 13, 12)
    month += 1
    end = datetime.combine(date(year, month, min(today.day, monthrange(year, month)[1])), opening)
    day = start
    while day < end:
        for slide, boundary in phases:
            next_timestamp = local_timestamp(day + boundary, zone)
            if next_timestamp > cursor:
                phase = deepcopy(slide)
                phase.find('duration').text = str(next_timestamp - cursor)
                show.append(phase)
            cursor = next_timestamp
        day += timedelta(days=1)
    return ET.ElementTree(show)


def publish(destination, contents):
    try:
        if destination.read_bytes() == contents:
            return
    except FileNotFoundError:
        pass

    destination.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    fd, name = mkstemp(dir=destination.parent)
    staged = Path(name)
    try:
        with fdopen(fd, 'wb') as output:
            output.write(contents)
            output.flush()
            fsync(output.fileno())
        staged.chmod(0o644)
        replace(staged, destination)
    finally:
        staged.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('template', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--zone', help='IANA time zone, defaulting to the system time zone')
    parser.add_argument('--date', type=date.fromisoformat, help='Local date, defaulting to today')
    parser.add_argument('--meson-install', action='store_true', help='Honor DESTDIR when staging the files')
    args = parser.parse_args()
    if args.meson_install:
        destdir = environ.get('DESTDIR', '')
        args.template = Path(destdir + str(args.template))
        args.output = Path(destdir + str(args.output))
    if args.zone:
        zone = ZoneInfo(args.zone)
    else:
        try:
            with open('/etc/localtime', 'rb') as file:
                zone = ZoneInfo.from_file(file)
        except FileNotFoundError:
            zone = timezone.utc
    today = args.date if args.date is not None else datetime.now(zone).date()
    contents = ET.tostring(render(args.template, zone, today).getroot(), encoding='utf-8')
    publish(args.output, contents)


if __name__ == '__main__':
    main()
