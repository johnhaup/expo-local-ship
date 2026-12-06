#!/bin/bash
# App Store header asset (5244x2950): large icon, app name, store subtitle, centred.
# store-header.sh <outdir> <icon> <title> <subtitle> <bg-top> <bg-bottom> <accent> <text> <muted> <font family or .ttf path>
#
# Title is the short app name, subtitle the store listing subtitle, colours and font the app's
# screenshots theme in ship.config.json. Writes header-5244x2950.png; the group stays inside the
# centre crop Apple uses for search results. `store:review` places ship/header/header-5244x2950.png
# on the version before submitting (placeHeader in src/store/connectApi.ts); Paperweight's asc.ts submit does the same.
# Needs ImageMagick 7 and rsvg-convert. The 2026-12-03 set, run from ~/Projects:
#   S=expo-local-ship/scripts/store-header.sh
#   $S sonic-casts/ship/header sonic-casts/assets/images/app-store-icon.png "Sonic Casts" "A podcast player" "#15274F" "#0A1631" "#0984E3" "#FFFFFF" "#AFBFE0" Poppins
#   $S sonic-stream/ship/header sonic-stream/assets/images/app-store-icon.png "Sonic Stream" "Subsonic Radio CarPlay Lyrics" "#1D232B" "#0E1114" "#E84393" "#FFFFFF" "#A3ABB7" Poppins
#   $S plate-weight/ship/header plate-weight/assets/icon.png "Plate Weight" "Calculator to load the bar" "#1a1d23" "#0f1317" "#3498db" "#ffffff" "#8a8d95" "SF Pro Display"
#   $S paycheck-planner/ship/header paycheck-planner/assets/icon.png "Paycheck Planner" "Bill tracker for every payday" "#1D232B" "#0E1114" "#26DE81" "#FFFFFF" "#A3ABB7" "SF Pro Display"
#   $S gym-notebook/ship/header gym-notebook/assets/icon.png "Gym Notebook" "Log your lifts like on paper" "#F7F3E8" "#EFE9DA" "#B4534B" "#2B2B33" "#6F6A5E" gym-notebook/node_modules/@expo-google-fonts/patrick-hand/400Regular/PatrickHand_400Regular.ttf
#   $S apron/ship/header apron/assets/icon.png "Apron" "Track tips & real hourly pay" "#1A1C1F" "#0E0F11" "#3CC48D" "#F2F2F0" "#A3A8AE" "SF Pro Display"
#   $S paperweight/ship/header paperweight/PaperweightApp/Assets.xcassets/AppIcon.appiconset/stormy-night.png "Paperweight" "Minimalist launcher" "#232323" "#111111" "#FFFFFF" "#FFFFFF" "#A3A3A3" "SF Pro Display"
#   $S knit-wit/ship/header knit-wit/assets/icon.png "Knit Wit" "PDF Patterns, Repeats, Stash" "#2A1F23" "#140E10" "#E890AC" "#F7EEF0" "#C9B5BB" "SF Pro Display"
set -euo pipefail
OUT=$1 ICON=$2 TITLE=$3 SUB=$4 BG0=$5 BG1=$6 ACC=$7 TXT=$8 MUT=$9 FONT=${10}
W=5244; H=2950; S=1350; R=$((S*225/1000)); GAP=200
mkdir -p "$OUT"; T=$(mktemp -d)
esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

magick "$ICON" -resize ${S}x${S}! \
  \( -size ${S}x${S} xc:none -fill white -draw "roundrectangle 0,0,$((S-1)),$((S-1)),$R,$R" \) \
  -alpha off -compose CopyOpacity -composite $T/icon.png
magick $T/icon.png \( +clone -background black -shadow 45x60+0+40 \) +swap -background none -layers merge +repage $T/icon-sh.png

# Title block on transparent, trimmed, so its real width centres the group
if [[ -f "$FONT" ]]; then
  # A font file (one weight): title and subtitle drawn from it directly
  magick -background none -font "$FONT" -fill "$TXT" -pointsize 210 label:"$TITLE" $T/t1.png
  magick -background none -font "$FONT" -fill "$MUT" -pointsize 112 label:"$SUB" $T/t2.png
  magick $T/t1.png $T/t2.png -background none -gravity west -splice 0x0 -append $T/text-raw.png
else
cat > $T/text.svg <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="3400" height="600">
<text x="20" y="250" font-family="$FONT" font-weight="700" font-size="190" fill="$TXT">$(esc "$TITLE")</text>
<text x="28" y="395" font-family="$FONT" font-weight="400" font-size="100" fill="$MUT">$(esc "$SUB")</text>
</svg>
SVG
rsvg-convert $T/text.svg -o $T/text-raw.png
fi
magick $T/text-raw.png -trim +repage $T/text.png
read TW TH < <(magick identify -format "%w %h\n" $T/text.png)
X=$(( (W - S - GAP - TW) / 2 ))

cat > $T/bg.svg <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="$W" height="$H">
<defs>
 <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="$BG0"/><stop offset="1" stop-color="$BG1"/></linearGradient>
 <radialGradient id="glow" cx="0.5" cy="0.45" r="0.55"><stop offset="0" stop-color="$ACC" stop-opacity="0.22"/><stop offset="1" stop-color="$ACC" stop-opacity="0"/></radialGradient>
</defs>
<rect width="$W" height="$H" fill="url(#bg)"/><rect width="$W" height="$H" fill="url(#glow)"/>
</svg>
SVG
rsvg-convert $T/bg.svg -o $T/bg.png
read SW SH < <(magick identify -format "%w %h\n" $T/icon-sh.png)
magick $T/bg.png \
  $T/icon-sh.png -geometry +$(( X - (SW-S)/2 ))+$(( (H-S)/2 - (SH-S)/2 + 20 )) -composite \
  $T/text.png -geometry +$(( X + S + GAP ))+$(( H/2 - TH/2 - 10 )) -composite \
  -alpha off -depth 8 "$OUT/header-5244x2950.png"
rm -rf $T
