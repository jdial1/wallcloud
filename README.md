# Wallcloud

An unofficial Android app based on [Supercell Wx](https://github.com/dpaulat/supercell-wx) (MIT License).
It shows NEXRAD and TDWR radar data and National Weather Service alerts. It needs no API keys.

## Build

- **GitHub:** push this folder to a repository. The `APK` workflow builds the app. Download `wallcloud-apk` from the run.
- **Android Studio:** open this folder, then run the `app` configuration.

## Structure

| Path (`app/src/main`) | Function |
| --- | --- |
| `java/.../MainActivity.java` | WebView, location, system bars |
| `java/.../Proxy.java` | Requests to the data hosts and placefile hosts |
| `assets/www/js/level2.js`, `level3.js`, `bzip2.js` | Radar decoders |
| `assets/www/js/radar-layer.js` | GPU radar layer |
| `assets/www/js/pane.js` | One map pane |
| `assets/www/js/storms.js`, `placefile.js`, `sound.js` | Storm tracks, placefiles, alert tones |
| `assets/www/js/forecast.js` | Current conditions, 48-hour forecast and its chart |
| `res/xml/shortcuts.xml` | App icon shortcuts |
| `assets/www/js/app.js` | Interface and state |

Licenses: `app/src/main/assets/www/licenses.txt`
