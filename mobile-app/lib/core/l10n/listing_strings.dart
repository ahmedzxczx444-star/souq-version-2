import 'package:intl/intl.dart' show NumberFormat;

import '../../shared/models/car_options.dart';
import 'app_strings.dart';

/// How a listing's fuel, gearbox and mileage read on buyer and dealer screens.
extension ListingStrings on AppStrings {
  String _t(String ar, String en) => isArabic ? ar : en;

  String get notSpecified => _t('غير محدد', 'Not specified');

  /// A fuel value as the listing stores it, English or Arabic, in this language.
  String fuelLabel(String value) {
    final fuel = canonicalCarOption(value);
    switch (fuel) {
      case 'Petrol':
        return _t('بنزين', 'Petrol');
      case 'Diesel':
        return _t('ديزل', 'Diesel');
      case 'Hybrid':
        return _t('هايبرد', 'Hybrid');
      case 'Electric':
        return _t('كهرباء', 'Electric');
      default:
        return fuel.isEmpty ? notSpecified : fuel;
    }
  }

  String transmissionValueLabel(String value) {
    final gearbox = canonicalCarOption(value);
    switch (gearbox) {
      case 'Manual':
        return _t('يدوي', 'Manual');
      case 'Automatic':
        return _t('أوتوماتيك', 'Automatic');
      default:
        return gearbox.isEmpty ? notSpecified : gearbox;
    }
  }

  /// "45,000 km", or "not specified" for a listing without a mileage.
  String mileageLabel(num? mileage, NumberFormat format) =>
      mileage == null ? notSpecified : '${format.format(mileage)} ${_t('كم', 'km')}';
}
