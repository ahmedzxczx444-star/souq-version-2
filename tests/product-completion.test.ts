// Regression tests for the product-completion phase: what one client saves must
// be shown correctly by the other. Real server process, throwaway database.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  adminToken,
  api,
  createCar,
  createDealer,
  createUser,
  login,
  placedImage,
  startTestServer,
  TestServer,
  withDb,
} from "./helpers";
import { canonicalOption, mileageLabel, optionLabel } from "../src/constants/carOptions";
import { translations } from "../src/constants/translations";
import { parseQuery, searchCars } from "../searchEngine";

let server: TestServer;

before(async () => {
  server = await startTestServer();
});

after(async () => {
  await server.stop();
});

async function dealerSession(kind: { category?: string; businessType?: string } = {}) {
  const dealer = createDealer(server, "active", kind);
  const token = (await login(server, dealer.email, dealer.password)).json.token as string;
  return { ...dealer, token };
}

const listing = (extra: Record<string, unknown> = {}) => ({
  make: "Fiat",
  model: "Tipo",
  year: 2021,
  price: 500000,
  mileage: 1000,
  location: "Cairo",
  fuel_type: "Petrol",
  transmission: "Automatic",
  description: "",
  images: [placedImage(server)],
  status: "available",
  ...extra,
});

/** The same car from every endpoint that sends cars to a client. */
async function carFromEveryEndpoint(carId: number, dealerId: number, dealerToken: string) {
  const buyer = createUser(server);
  const buyerToken = (await login(server, buyer.email, buyer.password)).json.token;
  await api(server, "POST", `/api/favorites/${carId}`, { token: buyerToken });
  const pick = (list: any[]) => list.find((c) => c.id === carId);
  return {
    list: pick((await api(server, "GET", "/api/cars")).json),
    detail: (await api(server, "GET", `/api/cars/${carId}`)).json,
    dealerPage: pick((await api(server, "GET", `/api/dealers/${dealerId}`)).json.cars),
    favourites: pick((await api(server, "GET", "/api/favorites", { token: buyerToken })).json),
    myListings: pick((await api(server, "GET", "/api/dealer/cars", { token: dealerToken })).json),
    admin: pick((await api(server, "GET", "/api/admin/cars", { token: await adminToken(server) })).json),
  };
}

describe("a listing without optional details never breaks a client", () => {
  test("an empty description and location are stored and sent as empty text", async () => {
    const dealer = await dealerSession();
    const created = await api(server, "POST", "/api/cars", { token: dealer.token, body: listing({ description: "", location: "" }) });
    assert.equal(created.status, 200);
    const row = withDb(server, (db) => db.prepare("SELECT description, location FROM cars WHERE id = ?").get(created.json.id));
    assert.deepEqual(row, { description: "", location: "" });

    // Emptying them in an edit behaves the same way.
    const edit = await api(server, "PUT", `/api/cars/${created.json.id}`, {
      token: dealer.token,
      body: listing({ description: "  ", location: undefined }),
    });
    assert.equal(edit.status, 200);
    const car = (await api(server, "GET", `/api/cars/${created.json.id}`)).json;
    assert.equal(car.description, "");
    assert.equal(car.location, "");
  });

  test("records already stored with NULL text or broken images are sent safely by every endpoint", async () => {
    const dealer = await dealerSession();
    const carId = createCar(server, dealer.dealerId);
    withDb(server, (db) =>
      db
        .prepare(
          "UPDATE cars SET description = NULL, location = NULL, fuel_type = NULL, transmission = NULL, mileage = NULL, images = 'null' WHERE id = ?"
        )
        .run(carId)
    );
    for (const [endpoint, car] of Object.entries(await carFromEveryEndpoint(carId, dealer.dealerId, dealer.token))) {
      assert.ok(car, `${endpoint} returns the car`);
      for (const field of ["location", "fuel_type", "transmission", "description"]) assert.equal(car[field], "", `${endpoint}: ${field}`);
      assert.deepEqual(car.images, [], `${endpoint}: images`);
      // Unknown mileage is not 0 km.
      assert.equal(car.mileage, null, `${endpoint}: mileage`);
    }
    // The stored record itself is left as it was.
    const row = withDb(server, (db) => db.prepare("SELECT description, mileage FROM cars WHERE id = ?").get(carId));
    assert.deepEqual(row, { description: null, mileage: null });
  });

  test("an edit that leaves out fuel and gearbox keeps them", async () => {
    const dealer = await dealerSession();
    const { json } = await api(server, "POST", "/api/cars", {
      token: dealer.token,
      body: listing({ fuel_type: "Diesel", transmission: "Manual" }),
    });
    const body = listing({ fuel_type: undefined, transmission: undefined });
    assert.equal((await api(server, "PUT", `/api/cars/${json.id}`, { token: dealer.token, body })).status, 200);
    const car = (await api(server, "GET", `/api/cars/${json.id}`)).json;
    assert.equal(car.fuel_type, "Diesel");
    assert.equal(car.transmission, "Manual");
  });

  test("a reel without a caption is sent with empty text", async () => {
    const dealer = await dealerSession();
    const reelId = withDb(server, (db) =>
      Number(
        db.prepare("INSERT INTO reels (dealer_id, video_url, caption) VALUES (?, '/uploads/reels/x.mp4', NULL)").run(dealer.dealerId)
          .lastInsertRowid
      )
    );
    const reels = (await api(server, "GET", "/api/reels")).json as any[];
    assert.equal(reels.find((r) => r.id === reelId).caption, "");
  });
});

describe("showroom details", () => {
  test("names and addresses are stored exactly as typed", async () => {
    const email = `escape-${Date.now()}@souq-test.invalid`;
    const name = `Ahmed & Sons "Auto" O'Neil`;
    const address = "12/3 شارع التسعين";
    const res = await api(server, "POST", "/api/auth/register", {
      body: {
        email,
        password: "a-test-password-1",
        name,
        role: "dealer",
        address,
        accept_terms: true,
        phone: "+201012345678",
        whatsapp_number: "+201012345678",
      },
    });
    assert.equal(res.status, 200);
    const row = withDb(server, (db) =>
      db
        .prepare("SELECT u.name AS userName, d.name, d.address, d.phone FROM users u JOIN dealers d ON d.user_id = u.id WHERE u.email = ?")
        .get(email)
    );
    assert.deepEqual(row, { userName: name, name, address, phone: "+201012345678" });
  });

  test("a profile update without a name is refused and keeps the showroom's name", async () => {
    const dealer = await dealerSession();
    for (const name of [undefined, null, "", "   ", 5]) {
      const res = await api(server, "PUT", "/api/dealer/profile", { token: dealer.token, body: { name, phone: "+201012345678" } });
      assert.equal(res.status, 400, JSON.stringify(name));
    }
    const row = withDb(server, (db) => db.prepare("SELECT name FROM dealers WHERE id = ?").get(dealer.dealerId));
    assert.deepEqual(row, { name: "Test Showroom" });
  });

  test("a showroom stored without a name, logo or phone is sent with empty text", async () => {
    const dealer = await dealerSession();
    withDb(server, (db) => db.prepare("UPDATE dealers SET name = NULL, logo = NULL, phone = NULL WHERE id = ?").run(dealer.dealerId));
    const admin = await adminToken(server);
    const pick = (list: any[]) => list.find((d) => d.id === dealer.dealerId);
    const answers = [
      pick((await api(server, "GET", "/api/dealers")).json),
      (await api(server, "GET", `/api/dealers/${dealer.dealerId}`)).json,
      pick((await api(server, "GET", "/api/admin/dealers", { token: admin })).json),
    ];
    for (const d of answers) assert.deepEqual([d.name, d.logo, d.phone], ["", "", ""]);
  });

  test("a profile update without a branch list keeps the branches and the cars assigned to them", async () => {
    const dealer = await dealerSession({ category: "multi_branch" });
    const branch = await api(server, "POST", "/api/dealer/branches", { token: dealer.token, body: { name: "Nasr City", address: "Cairo" } });
    assert.equal(branch.status, 200);
    const carId = createCar(server, dealer.dealerId);
    await api(server, "POST", `/api/dealer/branches/${branch.json.id}/move-car`, { token: dealer.token, body: { carId } });

    const res = await api(server, "PUT", "/api/dealer/profile", { token: dealer.token, body: { name: "Renamed", phone: "+201012345678" } });
    assert.equal(res.status, 200);
    const row = withDb(server, (db) => db.prepare("SELECT branch_id FROM cars WHERE id = ?").get(carId));
    assert.deepEqual(row, { branch_id: branch.json.id });
  });
});

describe("an administrator can undo hiding and suspending", () => {
  test("a suspended dealer stays in the list the dashboard loads, and approving restores it", async () => {
    const dealer = await dealerSession();
    const token = await adminToken(server);
    assert.equal((await api(server, "PUT", `/api/admin/dealers/${dealer.dealerId}/suspend`, { token })).status, 200);
    const listed = (await api(server, "GET", "/api/admin/dealers", { token })).json.find((d: any) => d.id === dealer.dealerId);
    assert.equal(listed.status, "suspended");
    assert.equal((await api(server, "GET", `/api/dealers/${dealer.dealerId}`)).status, 404);
    assert.equal((await api(server, "PUT", `/api/admin/dealers/${dealer.dealerId}/approve`, { token })).status, 200);
    assert.equal((await api(server, "GET", `/api/dealers/${dealer.dealerId}`)).status, 200);
  });

  test("a hidden listing can be shown again", async () => {
    const dealer = await dealerSession();
    const carId = createCar(server, dealer.dealerId);
    const token = await adminToken(server);
    await api(server, "PUT", `/api/admin/cars/${carId}/hide`, { token });
    assert.equal((await api(server, "GET", `/api/cars/${carId}`)).status, 404);
    assert.equal((await api(server, "PUT", `/api/admin/cars/${carId}/unhide`, { token })).status, 200);
    assert.equal((await api(server, "GET", `/api/cars/${carId}`)).status, 200);
  });
});

describe("fuel, gearbox and mileage read the same on both clients", () => {
  test("website and app values mean the same thing; unknown ones are kept", () => {
    assert.equal(canonicalOption("بنزين"), "Petrol");
    assert.equal(canonicalOption("سولار"), "Diesel");
    assert.equal(canonicalOption("hybrid"), "Hybrid");
    assert.equal(canonicalOption("يدوي"), "Manual");
    assert.equal(canonicalOption("غاز طبيعي"), "غاز طبيعي");
    assert.equal(canonicalOption(null), "");
  });

  test("labels follow the language, and missing values say so", () => {
    assert.equal(optionLabel("Petrol", translations.ar), "بنزين");
    assert.equal(optionLabel("بنزين", translations.en), "Petrol");
    assert.equal(optionLabel("", translations.en), "Not specified");
    assert.equal(mileageLabel(null, translations.en), "Not specified");
    assert.equal(mileageLabel(0, translations.en), "0 km");
  });

  test("searching for a hybrid finds listings saved by the app or the website", () => {
    const car = (id: number, fuel_type: string) => ({
      id, make: "Toyota", model: "Corolla", year: 2022, price: 900000, mileage: 1, location: "Cairo", fuel_type,
      transmission: "Automatic", description: "", images: [], status: "available",
    });
    const outcome = searchCars([car(1, "Hybrid"), car(2, "هايبرد"), car(3, "Petrol")] as any, "هايبرد");
    assert.equal(outcome.noExactMatch, false);
    assert.deepEqual(outcome.cars.map((c: any) => c.id).sort(), [1, 2]);
  });
});

describe("search understands what buyers write", () => {
  test("amounts without a digit, including the app's own suggestion", () => {
    assert.equal(parseQuery("أقل من مليون جنيه").maxPrice, 1_000_000);
    assert.equal(parseQuery("تحت مليونين").maxPrice, 2_000_000);
    assert.equal(parseQuery("اقل من نص مليون").maxPrice, 500_000);
    assert.equal(parseQuery("تحت مليون ونص").maxPrice, 1_500_000);
    assert.equal(parseQuery("اكتر من مليون").minPrice, 1_000_000);
    // Amounts with digits are read as before.
    assert.equal(parseQuery("أقل من 2 مليون").maxPrice, 2_000_000);
    assert.equal(parseQuery("تحت 1.5 مليون").maxPrice, 1_500_000);
    assert.equal(parseQuery("تحت 800 الف").maxPrice, 800_000);
    const between = parseQuery("بين 1 مليون و 2 مليون");
    assert.deepEqual([between.minPrice, between.maxPrice], [1_000_000, 2_000_000]);
    assert.equal(parseQuery("تويوتا كورولا").maxPrice, undefined);
  });

  test("petrol is a fuel, not a Mercedes-Benz", () => {
    assert.deepEqual(parseQuery("بنزين"), { fuel: "بنزين" });
    assert.equal(parseQuery("تويوتا بنزين").make, "Toyota");
    assert.equal(parseQuery("بنز").make, "Mercedes-Benz");
    assert.deepEqual(parseQuery("مرسيدس بنزين"), { make: "Mercedes-Benz", fuel: "بنزين" });
  });
});
