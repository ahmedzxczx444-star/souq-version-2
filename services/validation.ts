// Server-side validation of a car listing as the website and the app send it.
// Clients validate too, but only this decides what is stored.

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export const CAR_STATUSES = ["available", "reserved", "sold"] as const;

/** A whole number from a JSON number or a string of digits; null when absent. */
function wholeNumber(value: unknown, field: string, min: number, max: number, required: boolean): number | null {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ValidationError(`${field} is required`);
    return null;
  }
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) n = Number(value);
  else throw new ValidationError(`${field} must be a whole number`);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new ValidationError(`${field} must be a whole number`);
  if (n < min || n > max) throw new ValidationError(`${field} must be between ${min} and ${max}`);
  return n;
}

function text(value: unknown, field: string, maxLength: number, required: boolean): string | null {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw new ValidationError(`${field} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new ValidationError(`${field} is required`);
  if (trimmed.length > maxLength) throw new ValidationError(`${field} must be ${maxLength} characters or fewer`);
  // Control characters (other than line breaks and tabs in long text) are never part of a listing.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) throw new ValidationError(`${field} contains invalid characters`);
  return trimmed || null;
}

export interface CarFields {
  make: string;
  model: string;
  year: number;
  price: number;
  mileage: number | null;
  location: string;
  fuel_type: string | null;
  transmission: string | null;
  description: string;
}

/**
 * The text and number fields of a car listing, checked and normalised.
 * Images, video and status are checked by the caller (they need the database).
 */
export function validateCarFields(body: any, now: Date = new Date()): CarFields {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("Invalid request");
  const make = text(body.make, "Make", 50, true)!;
  const model = text(body.model, "Model", 60, true)!;
  const year = wholeNumber(body.year, "Year", 1950, now.getUTCFullYear() + 1, true)!;
  const price = wholeNumber(body.price, "Price", 1, 1_000_000_000, true)!;
  const mileage = wholeNumber(body.mileage, "Mileage", 0, 2_000_000, false);
  return {
    make,
    model,
    year,
    price,
    mileage,
    // Stored as "" when left empty: both clients show these on every listing.
    location: text(body.location, "Location", 100, false) ?? "",
    fuel_type: text(body.fuel_type, "Fuel type", 30, false),
    transmission: text(body.transmission, "Transmission", 30, false),
    description: text(body.description, "Description", 5000, false) ?? "",
  };
}
