// Problems the Phase 2 load tests found. Real server process, throwaway database.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { normalizeText, searchCars } from "../searchEngine";
import { api, createCar, createDealer, createUser, startTestServer, TestServer, withDb } from "./helpers";

let server: TestServer;
before(async () => {
  server = await startTestServer();
});
after(async () => {
  await server.stop();
});

/** The fastest of five answers: what the query itself costs, without a busy computer's pauses. */
async function fastest(route: string): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    assert.equal((await api(server, "GET", route)).status, 200);
    times.push(performance.now() - start);
  }
  return Math.min(...times);
}

test("favourites, listings and followers are counted correctly, including none and deleted cars", async () => {
  const dealer = createDealer(server, "active");
  const empty = createDealer(server, "active");
  const [saved, unsaved] = [createCar(server, dealer.dealerId), createCar(server, dealer.dealerId)];
  const fans = [createUser(server), createUser(server), createUser(server)];
  withDb(server, (db) => {
    db.pragma("foreign_keys = OFF");
    for (const fan of fans) db.prepare("INSERT INTO favorites (user_id, car_id) VALUES (?, ?)").run(fan.id, saved);
    db.prepare("INSERT INTO favorites (user_id, car_id) VALUES (?, 999999)").run(fans[0].id);
    for (const fan of fans.slice(0, 2)) db.prepare("INSERT INTO dealer_follows (user_id, dealer_id) VALUES (?, ?)").run(fan.id, dealer.dealerId);
  });

  const cars = (await api(server, "GET", "/api/cars")).json as any[];
  assert.equal(cars.find((c) => c.id === saved).favorites_count, 3);
  assert.equal(cars.find((c) => c.id === unsaved).favorites_count, 0);

  const dealers = (await api(server, "GET", "/api/dealers")).json as any[];
  const counts = (id: number) => {
    const d = dealers.find((x) => x.id === id);
    return [d.car_count, d.followers_count];
  };
  assert.deepEqual(counts(dealer.dealerId), [2, 2]);
  assert.deepEqual(counts(empty.dealerId), [0, 0]);
  const top = (await api(server, "GET", "/api/dealers?type=top")).json as any[];
  assert.equal(top.length, 6, "a dealer without listings can still be listed");
  assert.ok(top.every((d) => typeof d.car_count === "number" && typeof d.followers_count === "number" && typeof d.score === "number"));
});

test("listings stay fast with 1,000 cars and 20,000 favourites", async () => {
  const dealer = createDealer(server, "active");
  withDb(server, (db) => {
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      const car = db.prepare("INSERT INTO cars (dealer_id, make, model, year, price, images, status) VALUES (?, 'Kia', 'Rio', 2020, 500000, '[]', 'available')");
      const ids = Array.from({ length: 1000 }, () => Number(car.run(dealer.dealerId).lastInsertRowid));
      const favourite = db.prepare("INSERT INTO favorites (user_id, car_id) VALUES (?, ?)");
      for (let user = 100_001; user <= 100_020; user++) for (const id of ids) favourite.run(user, id);
    })();
  });
  const cars = (await api(server, "GET", "/api/cars")).json as any[];
  assert.equal(cars.filter((c) => c.favorites_count === 20).length, 1000);
  // Counting per listing read 20 million rows, about a second; counting once takes a few hundredths of one.
  const ms = await fastest("/api/cars");
  assert.ok(ms < 400, `took ${Math.round(ms)} ms`);
});

describe("search", () => {
  test("remembered texts give the same result as the first time, whatever came in between", () => {
    const samples = ["إأآٱ ى ة ؤ ئ ٠١٢٣", "A-B_C/D.e", "سيارةٌ ممتازة ــ!", "😀 سيارة", " ", ""];
    const first = samples.map(normalizeText);
    assert.deepEqual(first.slice(0, 2), ["اااا ي ه و ي 0123", "a b c d.e"]);
    assert.deepEqual(samples.map(normalizeText), first);
    for (let i = 0; i < 3000; i++) normalizeText("نص طويل ".repeat(500) + i); // more than is remembered
    assert.deepEqual(samples.map(normalizeText), first);
  });

  test("an edited description is searched as it is now, not as it was", () => {
    const car: any = { id: 1, make: "Kia", model: "Rio", year: 2020, price: 1, description: "panorama", images: [], status: "available" };
    assert.equal(searchCars([car], "panorama").noExactMatch, false);
    car.description = "sunroof";
    assert.equal(searchCars([car], "panorama").noExactMatch, true);
    assert.equal(searchCars([car], "sunroof").noExactMatch, false);
  });
});

test("idle connections stay open longer than the proxy in front keeps them", async () => {
  const res = await fetch(`${server.baseUrl}/api/health`);
  await res.text();
  assert.equal(res.headers.get("keep-alive"), "timeout=75");
});
