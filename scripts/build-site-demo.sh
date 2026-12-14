#!/bin/sh
# The real v2 page, built into site/app for the download page's intro, which plays it in a
# frame and hands it its data (site/index.html: bedrockDemo) in place of Electron's bridge.
set -e
cd "$(dirname "$0")/../v2"
npx vite build --base=./ --outDir ../site/app --emptyOutDir
perl -0pi -e 's|<script type="module"|<script>try { if (parent !== window \&\& parent.bedrockDemo) window.v2 = parent.bedrockDemo(); } catch (e) {}</script>\n    <script type="module"|' ../site/app/index.html
chmod -R a+rX ../site/app
