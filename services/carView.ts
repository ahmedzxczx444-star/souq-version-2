// How stored rows are sent to the website and the app. Both clients treat these
// text fields as always present, so an empty one is sent as "" and never as null:
// one listing without a description must not break a whole page of listings.

export function parseImageList(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** A `cars` row (with any joined columns) as the API returns it. Mileage may be null: unknown is not 0 km. */
export function presentCar<T extends Record<string, any>>(row: T) {
  return {
    ...row,
    location: row.location ?? "",
    fuel_type: row.fuel_type ?? "",
    transmission: row.transmission ?? "",
    description: row.description ?? "",
    images: parseImageList(row.images),
  };
}

/** A `dealers` row: the fields both clients always show. */
export function presentDealer<T extends Record<string, any>>(row: T) {
  return { ...row, name: row.name ?? "", logo: row.logo ?? "", phone: row.phone ?? "" };
}
