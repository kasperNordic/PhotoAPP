# Portræt Studio – status

Midlertidigt navn. Omdøb: `src/config/app.ts` (`APP_NAME`) + `name`/`slug`/`bundleIdentifier`/`package` i `app.json`.

## Stak (låst i package-lock.json)
Expo SDK 58.1 · React Native 0.88.2 · React 19.3 · @shopify/react-native-skia 2.14.0 · Reanimated 4.7 / Worklets 0.13 · Gesture Handler 3.3 · TypeScript 6.0.
Expo development build (CNG: `android/` og `ios/` genereres med `expo prebuild`, ikke committet).

## Kommandoer
```
npm ci
npm test              # 19 enheds-/pixeltests, headless Skia (CanvasKit) i Node
npm run typecheck
npm run bundle:android   # JS-bundle til Android (Hermes) – tjek af at alt kompilerer
npx expo prebuild --platform android && npx expo run:android   # kræver Android SDK
```
Uden netværk mod api.expo.dev: sæt `EXPO_OFFLINE=1`.

## Milepæl 1 – stand (2026-12-11)
| Funktion | Kode | Verificeret |
|---|---|---|
| Import via systemets fotovælger, kopi ind i kladde, orientering bagt ind, EXIF/GPS fjernet | ✓ | kun typecheck/bundle – ikke på enhed |
| Atomisk kladdelagring (.tmp → .bak → project.json) og gendannelse | ✓ | Node-test (afbrudt skrivning) |
| Fortryd/gentag (én gestus = ét trin) | ✓ | Node-test |
| Zoom/panorering (pinch, 1 eller 2 fingre) | ✓ | ikke på enhed |
| Før/efter (hold; dobbelttryk eller skærmlæser låser) samme udsnit | ✓ | pixeltest (samme framing uden ændringer) |
| Lys: eksponering, kontrast, højlys, skygger, mætning, varme | ✓ | pixeltest (identitet, +1 EV) |
| Beskær/rotér: 90°, ret op ±45°, formatforhold, vis hele originalen | ✓ | geometri-tests |
| Pletfjerning med ét tryk (auto-kilde) | ✓ | pixeltests på 4 hudtoner: plet væk, tekstur bevaret, pixels udenfor uændrede |
| Manuel kilde (træk i stiplet cirkel), styrke, til/fra, slet | ✓ | ikke på enhed |
| Ændringsliste (til/fra/fjern pr. effekt) | ✓ | ikke på enhed |
| Eksport JPEG/PNG fuld opløsning, filen dekodes igen og dimensioner kontrolleres | ✓ | pixeltest: patch-placering efter 90°+5°+4:5-beskæring; PNG tabsfri |
| Gem i Fotos / Del, status, prøv igen, kladde bevares | ✓ | ikke på enhed |

## Én build – opdateringer i appen (OTA)
- `expo-updates` med fast `runtimeVersion: "1"`. Alle senere JS-/asset-ændringer sendes som opdatering til den installerede app; startskærmen viser "Ny version klar".
- Native moduler lagt i første build, så senere milepæle kan være JS-only: Skia, gesture/reanimated, image-picker/manipulator, media-library, sharing, file-system, haptics, localization, secure-store (API-nøgler), network (offline-detektion), **react-native-fast-tflite** (lokale ML-modeller til ansigtspunkter/segmentering; modeller kan hentes som filer).
- Regel: en ny native afhængighed eller ændret config-plugin kræver ny build og hævet `runtimeVersion`. Undgå det; brug JS, Skia-shaders eller TFLite-modeller.
- Mangler: opdateringsserver (`updates.url`). EAS Update kræver Expo-konto; alternativ er egen server med expo-updates-protokollen.

## Arkitektur
- `src/project/` projektformat v1 (orig-px koordinater, stabile op-ID'er), geometri (orig → output matrix + invers), historik.
- `src/render/` samme SkSL og samme kode til preview (skala ≤2048 px) og eksport (skala 1). Rækkefølge: heal → lys → geometri. Kun små vinduer læses til JS (heal-kildesøgning).
- `src/storage/` kladder (`<documents>/drafts/<id>/`), midlertidige eksportfiler i cache slettes ved luk og ved start.
- `src/screens/` Start, Editor, ExportSheet. `src/i18n` dansk/engelsk.

## Kendte begrænsninger / næste skridt
1. **Ingen Android-build endnu**: skymiljøet blokerer dl.google.com (Android SDK). Bygges på Windows-PC med Android Studio, eller EAS Build (kræver Expo-konto).
2. iOS: kræver macOS eller EAS Build + Apple-udviklerkonto.
3. Ikke lavet: forskudt lup, synlig maske, haptik-/bevægelsesindstillinger ud over systemets, licenseret demoportræt, beskæringshåndtag (kun formatforhold + centreret), ydelsesmålinger på enhed, HEIC-test.
4. Heal-farvekorrektion er konstant forskydning; ved synlig kant → gradient-/Poisson-blending.
5. Milepæl 2+ (retouchering, form, look, baggrund) og "Redigér med tekst" (afventer valg af generator).
