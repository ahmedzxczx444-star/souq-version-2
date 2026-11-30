// Fuel and gearbox values shared with the app (add_car_screen.dart). Listings may
// also hold the Arabic values the website stored before; both mean the same thing.

export const FUELS = ["Petrol", "Diesel", "Hybrid", "Electric"] as const;
export const GEARBOXES = ["Automatic", "Manual"] as const;

const ALIASES: Record<string, string> = {
  petrol: "Petrol", gasoline: "Petrol", "بنزين": "Petrol",
  diesel: "Diesel", "ديزل": "Diesel", "سولار": "Diesel",
  hybrid: "Hybrid", "هايبرد": "Hybrid",
  electric: "Electric", "كهرباء": "Electric",
  automatic: "Automatic", "أوتوماتيك": "Automatic",
  manual: "Manual", "يدوي": "Manual",
};

/** The shared value for a stored one ("بنزين" → "Petrol"); anything unknown is kept as it is. */
export function canonicalOption(value: string | null | undefined): string {
  const trimmed = (value || "").trim();
  return ALIASES[trimmed.toLowerCase()] || trimmed;
}

/** What visitors see for a stored fuel or gearbox value, in the current language. */
export function optionLabel(value: string | null | undefined, t: any): string {
  const key = canonicalOption(value);
  return t[`option${key}`] || key || t.notSpecified;
}

/** "45,000 كم", or "not specified" when the listing has no mileage. */
export function mileageLabel(mileage: number | null | undefined, t: any): string {
  return typeof mileage === "number" ? `${mileage.toLocaleString()} ${t.km}` : t.notSpecified;
}
