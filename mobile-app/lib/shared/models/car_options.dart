/// Fuel and gearbox values shared with the website
/// (src/constants/carOptions.ts). Listings may also hold the Arabic values
/// the website stored before; both mean the same thing.
const fuelOptions = ['Petrol', 'Diesel', 'Hybrid', 'Electric'];
const gearboxOptions = ['Automatic', 'Manual'];

const _aliases = {
  'petrol': 'Petrol',
  'gasoline': 'Petrol',
  'بنزين': 'Petrol',
  'diesel': 'Diesel',
  'ديزل': 'Diesel',
  'سولار': 'Diesel',
  'hybrid': 'Hybrid',
  'هايبرد': 'Hybrid',
  'electric': 'Electric',
  'كهرباء': 'Electric',
  'automatic': 'Automatic',
  'أوتوماتيك': 'Automatic',
  'manual': 'Manual',
  'يدوي': 'Manual',
};

/// The shared value for a stored one ("بنزين" becomes "Petrol"); anything
/// unknown is kept as it is.
String canonicalCarOption(String? value) {
  final trimmed = (value ?? '').trim();
  return _aliases[trimmed.toLowerCase()] ?? trimmed;
}
