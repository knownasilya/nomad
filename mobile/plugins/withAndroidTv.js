// Config plugin: the phone's APK is an Android TV app too (ADR-0065). It adds to the generated
// manifest what Google TV's home screen looks for:
// - a LEANBACK_LAUNCHER entry and a banner, so the app has a tile there;
// - touch, a camera, a microphone and the rest as things the app can use and doesn't need: a permission
//   makes Android assume the hardware is required, and then a TV refuses the app.
// And it lets the app see the TV's speech engine and speech recognizer (modules/nomad-tv), which Android
// 11 hides otherwise.
// At run time Platform.isTV decides (lib/onTv.ts).
const fs = require('fs')
const path = require('path')
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('@expo/config-plugins')

const NOT_NEEDED = [
  'android.software.leanback',
  'android.hardware.touchscreen',
  'android.hardware.faketouch',
  'android.hardware.camera',
  'android.hardware.camera.autofocus',
  'android.hardware.microphone',
  'android.hardware.telephony',
  'android.hardware.location',
  'android.hardware.screen.portrait',
  'android.hardware.fingerprint'
]
const BANNER = 'assets/images/tv-banner.png' // 320x180, drawn at xhdpi

function withManifest (config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest
    const features = manifest['uses-feature'] || (manifest['uses-feature'] = [])
    for (const name of NOT_NEEDED) {
      const had = features.find((f) => f.$['android:name'] === name)
      if (had) had.$['android:required'] = 'false'
      else features.push({ $: { 'android:name': name, 'android:required': 'false' } })
    }

    const queries = manifest.queries || (manifest.queries = [{}])
    const intents = queries[0].intent || (queries[0].intent = [])
    for (const name of ['android.intent.action.TTS_SERVICE', 'android.speech.RecognitionService']) {
      if (!intents.some((i) => i.action?.some((a) => a.$['android:name'] === name))) intents.push({ action: [{ $: { 'android:name': name } }] })
    }

    AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults).$['android:banner'] = '@drawable/tv_banner'
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(config.modResults)
    const launcher = activity['intent-filter'].find((f) => f.category?.some((c) => c.$['android:name'] === 'android.intent.category.LAUNCHER'))
    const LEANBACK = 'android.intent.category.LEANBACK_LAUNCHER'
    if (!launcher.category.some((c) => c.$['android:name'] === LEANBACK)) launcher.category.push({ $: { 'android:name': LEANBACK } })
    return config
  })
}

const withBanner = (config) =>
  withDangerousMod(config, ['android', (config) => {
    const dir = path.join(config.modRequest.platformProjectRoot, 'app/src/main/res/drawable-xhdpi')
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(path.join(config.modRequest.projectRoot, BANNER), path.join(dir, 'tv_banner.png'))
    return config
  }])

module.exports = (config) => withBanner(withManifest(config))
