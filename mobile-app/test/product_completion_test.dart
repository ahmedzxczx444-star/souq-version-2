// Regression tests for the product-completion phase: what the website saves
// must load and read correctly in the app.
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';
import 'package:mobile_app/core/l10n/app_strings.dart';
import 'package:mobile_app/core/l10n/listing_strings.dart';
import 'package:mobile_app/features/cars/data/car_filters.dart';
import 'package:mobile_app/shared/models/car.dart';
import 'package:mobile_app/shared/models/car_options.dart';
import 'package:mobile_app/shared/models/dealer.dart';
import 'package:mobile_app/shared/models/reel.dart';

Map<String, dynamic> carJson(Map<String, dynamic> extra) => {
      'id': 1,
      'dealer_id': 2,
      'make': 'Toyota',
      'model': 'Corolla',
      'year': 2020,
      'price': 780000,
      'mileage': 45000,
      'fuel_type': 'بنزين',
      'transmission': 'Automatic',
      'description': 'Clean',
      'images': <String>['/uploads/cars/a.jpg'],
      'location': 'Cairo',
      'status': 'available',
      ...extra,
    };

void main() {
  group('incomplete records still load', () {
    test('a listing with every optional field null', () {
      final car = Car.fromJson(carJson({
        'mileage': null,
        'fuel_type': null,
        'transmission': null,
        'description': null,
        'location': null,
      }));
      expect(car.description, '');
      expect(car.location, '');
      expect(car.fuelType, '');
      expect(car.transmission, '');
      expect(car.mileage, isNull, reason: 'unknown is not 0 km');
      expect(car.copyWith(price: 1).mileage, isNull);
      expect(car.copyWith(mileage: 5).copyWith(mileage: null).mileage, isNull);
      expect(Car.fromJson(car.toJson()), car);
    });

    test('a listing with optional fields missing altogether', () {
      final json = carJson({})..removeWhere((k, _) => k == 'description' || k == 'mileage');
      expect(Car.fromJson(json).description, '');
      expect(Car.fromJson(json).mileage, isNull);
    });

    test('complete listings are unchanged', () {
      final car = Car.fromJson(carJson({}));
      expect([car.description, car.location, car.fuelType, car.mileage], ['Clean', 'Cairo', 'بنزين', 45000]);
    });

    test('a showroom without a name, logo or phone, and a reel without a caption', () {
      final dealer = Dealer.fromJson({
        'id': 1,
        'name': null,
        'logo': null,
        'phone': null,
        'rating': 0,
        'branches_count': 1,
        'reviews_count': 0,
        'is_luxury': 0,
      });
      expect([dealer.name, dealer.logo, dealer.phone], ['', '', '']);
      final reel = Reel.fromJson({'id': 1, 'dealer_id': 2, 'video_url': '/uploads/reels/a.mp4', 'caption': null});
      expect(reel.caption, '');
    });
  });

  group('website and app fuel and gearbox values', () {
    test('mean the same thing; unknown ones are kept', () {
      expect(canonicalCarOption('بنزين'), 'Petrol');
      expect(canonicalCarOption('سولار'), 'Diesel');
      expect(canonicalCarOption(' HYBRID '), 'Hybrid');
      expect(canonicalCarOption('يدوي'), 'Manual');
      expect(canonicalCarOption('غاز طبيعي'), 'غاز طبيعي');
      expect(canonicalCarOption(null), '');
    });

    test('labels follow the language, and missing values say so', () {
      expect(AppStrings.ar.fuelLabel('Petrol'), 'بنزين');
      expect(AppStrings.en.fuelLabel('سولار'), 'Diesel');
      expect(AppStrings.en.fuelLabel('غاز طبيعي'), 'غاز طبيعي', reason: 'never relabelled as petrol');
      expect(AppStrings.en.transmissionValueLabel(''), 'Not specified');
      final number = NumberFormat.decimalPattern('en');
      expect(AppStrings.en.mileageLabel(45000, number), '45,000 km');
      expect(AppStrings.en.mileageLabel(null, number), 'Not specified');
    });

    test('one fuel filter finds listings from both clients', () {
      final cars = [
        Car.fromJson(carJson({'id': 1, 'fuel_type': 'بنزين'})),
        Car.fromJson(carJson({'id': 2, 'fuel_type': 'Petrol'})),
        Car.fromJson(carJson({'id': 3, 'fuel_type': 'Diesel'})),
      ];
      expect(const CarFilters(fuelType: 'Petrol').apply(cars).map((c) => c.id), [1, 2]);
      expect(const CarFilters().apply(cars).length, 3);
    });

    test('sorting by lowest mileage puts unknown mileage last', () {
      final cars = [
        Car.fromJson(carJson({'id': 1, 'mileage': null})),
        Car.fromJson(carJson({'id': 2, 'mileage': 90000})),
        Car.fromJson(carJson({'id': 3, 'mileage': 0})),
      ];
      expect(const CarFilters(sort: CarSort.lowestMileage).apply(cars).map((c) => c.id), [3, 2, 1]);
    });
  });
}
