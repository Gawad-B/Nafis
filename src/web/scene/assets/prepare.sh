#!/bin/sh
# Turns the Poly Haven downloads (assets-raw/, not in the repository; see CREDITS.md) into the small files the scene ships.
# Run from the project root: sh src/web/scene/assets/prepare.sh
set -e
R=assets-raw
A=src/web/scene/assets
for name in factory_brick rectangular_facade_tiles_02 clean_asphalt rectangular_paving grass_ground laminate_floor_02 granite_tile grey_roof_01; do
  magick "$R/$name/diffuse.jpg" -resize 512x512 -quality 80 "$A/${name}_diff.jpg"
  magick "$R/$name/nor_gl.jpg" -resize 512x512 -quality 82 "$A/${name}_nor.jpg"
done
cp "$R/sky/belfast_sunset_puresky_1k.hdr" "$A/sky.hdr"
