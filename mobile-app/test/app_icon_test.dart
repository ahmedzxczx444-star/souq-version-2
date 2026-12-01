// The Android launcher icon shows the approved circular logo, whole and in its
// own proportions. The logo is only the app's external icon: it is not bundled
// as an image, so no screen can show it.
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';

const _res = 'android/app/src/main/res';
const _scales = {'mdpi': 1.0, 'hdpi': 1.5, 'xhdpi': 2.0, 'xxhdpi': 3.0, 'xxxhdpi': 4.0};

/// The image's size, the box around everything visible, and its middle colour.
Future<({int width, int height, ui.Rect art, List<int> centre})> _read(String path) async {
  final codec = await ui.instantiateImageCodec(File(path).readAsBytesSync());
  final image = (await codec.getNextFrame()).image;
  final ByteData pixels = (await image.toByteData(format: ui.ImageByteFormat.rawStraightRgba))!;
  var left = image.width, top = image.height, right = -1, bottom = -1;
  for (var y = 0; y < image.height; y++) {
    for (var x = 0; x < image.width; x++) {
      if (pixels.getUint8((y * image.width + x) * 4 + 3) < 128) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  // Above the text, where the logo is plain green.
  final at = ((image.height ~/ 4) * image.width + image.width ~/ 2) * 4;
  return (
    width: image.width,
    height: image.height,
    art: ui.Rect.fromLTRB(left.toDouble(), top.toDouble(), right + 1.0, bottom + 1.0),
    centre: [for (var i = 0; i < 4; i++) pixels.getUint8(at + i)],
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  for (final MapEntry(key: density, value: scale) in _scales.entries) {
    test('$density icons show the whole logo, undistorted and inside the safe area', () async {
      final adaptive = await _read('$_res/drawable-$density/ic_launcher_foreground.png');
      final legacy = await _read('$_res/mipmap-$density/ic_launcher.png');
      expect([adaptive.width, adaptive.height], [108 * scale, 108 * scale]);
      expect([legacy.width, legacy.height], [48 * scale, 48 * scale]);

      for (final icon in [adaptive, legacy]) {
        // The artwork is 1039 x 1044 px. Small sizes round to whole pixels.
        expect(icon.art.width, closeTo(icon.art.height * 1039 / 1044, 1.5));
        expect(icon.art.center.dx, closeTo(icon.width / 2, 1));
        expect(icon.art.center.dy, closeTo(icon.height / 2, 1));
        final [red, green, blue, alpha] = icon.centre;
        expect(alpha, greaterThanOrEqualTo(254), reason: 'solid; the icon tool rounds 255 to 254 at some sizes');
        expect([red < 20, green > 50 && green < 85, blue < 50], everyElement(isTrue), reason: 'the dark green');
      }

      // ic_launcher.xml draws the adaptive image with a 16% inset, on 108 dp.
      final dp = adaptive.art.longestSide * 108 * (1 - 2 * 0.16) / adaptive.width;
      expect(dp, lessThanOrEqualTo(66.8), reason: '66 dp, plus rounding to whole pixels');
      expect(dp, greaterThan(64));
    });
  }

  test('the icon settings match, and no screen can use the logo', () {
    final xml = File('$_res/mipmap-anydpi-v26/ic_launcher.xml').readAsStringSync();
    expect(xml, contains('@drawable/ic_launcher_foreground'));
    expect(xml, contains('android:inset="16%"'));
    expect(
      File('android/app/src/main/AndroidManifest.xml').readAsStringSync(),
      contains('android:icon="@mipmap/ic_launcher"'),
    );
    // Android 12 and later would otherwise show the launcher icon as the splash.
    for (final folder in ['values-v31', 'values-night-v31']) {
      expect(
        File('$_res/$folder/styles.xml').readAsStringSync(),
        contains('<item name="android:windowSplashScreenAnimatedIcon">@drawable/android12splash</item>'),
      );
    }

    final bundled = File('pubspec.yaml').readAsStringSync().replaceAll('\r', '').split('\n  assets:\n').last;
    expect(bundled, isNot(contains('branding')));
    for (final file in Directory('lib').listSync(recursive: true).whereType<File>()) {
      if (!file.path.endsWith('.dart')) continue;
      expect(file.readAsStringSync(), isNot(contains('assets/branding')), reason: file.path);
    }
  });
}
