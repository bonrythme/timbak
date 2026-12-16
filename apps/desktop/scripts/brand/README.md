# Logo et icônes TIMBAK (T4.4, ADR-050)

Source : `horizontal-blanc.svg` fourni par Nicolas (dossier du projet). Depuis la racine du dépôt :

```sh
PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium node apps/desktop/scripts/brand/extract-logo.mjs <horizontal-blanc.svg> packages/ui/src/assets
PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium node apps/desktop/scripts/brand/build-icons.mjs
pnpm --filter @timbak/desktop tauri icon src-tauri/app-icon.png   # puis retirer icons/android et icons/ios
```

- `timbak-logo.svg` / `timbak-mark.svg` : `currentColor`, jamais déformés ni en dégradé.
- Icônes : monogramme `#F4F5F7` sur `#0E0F11`, 56 % du côté (≈ 22 % de marge).
- `apps/mobile/resources/` : sources des icônes Capacitor, posées dans les projets natifs en PR 1c.
