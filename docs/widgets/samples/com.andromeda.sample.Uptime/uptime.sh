#!/bin/sh
# /proc supplies the sample data; output is a complete format 1 document.
IFS=' ' read -r uptime_seconds rest < /proc/uptime
uptime_seconds=${uptime_seconds%%.*}
days=$((uptime_seconds / 86400))
hours=$((uptime_seconds / 3600 % 24))
printf '{"format":1,"background":"surfaceContainer","layouts":{"2x1":{"type":"column","padding":8,"spacing":4,"children":[{"type":"text","text":"Up %s days, %s hours","style":"body","maxLines":1,"color":"onSurface"},{"type":"button","label":"Refresh","icon":"view-refresh-symbolic","style":"tonal","action":{"type":"refresh"}}]}}}\n' "$days" "$hours"
