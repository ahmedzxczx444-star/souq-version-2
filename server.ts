import express from "express";
import { createServer as createViteServer } from "vite";
import cors from "cors";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { createServer } from "http";
import multer from "multer";
import fs from "fs";
import dotenv from "dotenv";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import validator from "validator";
import xss from "xss-clean";
import { GoogleGenAI, Type } from "@google/genai";
import { searchCars, searchCarsByFilters, SearchParsed, BRAND_COUNTRY_MAP } from "./searchEngine";
import { initOtpService, sendOtp, verifyOtp, clearExpiredOtps } from "./services/otpService";
import { automaticBackupRoot, createBackupSchedule } from "./services/backup";
import { useClientAddress } from "./services/clientAddress";
import { createMonitoring } from "./services/monitoring";
import { createObjectStore } from "./services/objectStore";
import { backupDay, createR2Schedule } from "./services/r2Backup";
import { sendAlertEmail } from "./services/emailService";
import { isValidEgyptE164 } from "./phoneUtils";
import { createDealerCategoryRouter } from "./routes/dealerCategory";
import { createImporterRouter } from "./routes/importer";
import { createOfficialAgentRouter } from "./routes/officialAgent";
import { createPartsRouter } from "./routes/parts";
import { createPartsOrdersRouter } from "./routes/partsOrders";
import { createModerationRouter } from "./routes/moderation";
import { eraseAccount } from "./services/accountDeletion";
import { LEGAL_TERMS_VERSION } from "./services/legal";
import { classifyDomain } from "./ai/domainClassifier";
import { searchParts, searchPartsByFilters, parsePartQuery } from "./ai/partsSearchEngine";
import { respondWithPartsCandidates, buildDeterministicPartsReply } from "./ai/partsChat";
import { loadConfig, ConfigError, AppConfig } from "./config";
import {
  discardCreated,
  ensureMediaSchema,
  fileOwner,
  freeBytes,
  looksLikeVideo,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  MediaError,
  mediaLimitsFromEnv,
  pruneUnattachedUploads,
  readHead,
  recordFile,
  releaseFiles,
  removeQuietly,
  resolveImages,
  resolveLogo,
  sniffImage,
  storageRefusal,
  uploadedPath,
} from "./services/media";
import { CAR_STATUSES, validateCarFields, ValidationError } from "./services/validation";
import { parseImageList, presentCar, presentDealer } from "./services/carView";
import {
  accountBlockReason,
  bootstrapAccounts,
  bumpTokenVersion,
  makeAsyncSafe,
  selfServiceResetAllowed,
  unusablePasswordHash,
} from "./services/accounts";

dotenv.config();

// Resolve configuration first: in production a missing or example secret
// stops the process here, before the database is touched.
let config: AppConfig;
try {
  config = loadConfig();
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}

// Non-secret summary, so a deploy log shows at a glance what the process is using.
console.log(
  `[config] mode=${config.nodeEnv} port=${config.port} database=${config.databasePath} uploads=${config.uploadsDir} ` +
  `seedDemoData=${config.seedDemoDataConfigured ? config.seedDemoData : "unset"} corsOrigins=${config.corsOrigins.length}`
);
for (const warning of config.warnings) console.error(`[config] WARNING: ${warning}`);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
const db = new Database(config.databasePath);

// Subscription and Promotion System Configuration (Feature Flag)
const SUBSCRIPTION_SYSTEM_ENABLED = false;

// Dealer categories (multi-branch/chain/importer/official-agent dashboards) and the
// auto-parts marketplace ship dark behind these flags until each phase is verified in
// production. Both default false: zero user-visible change until explicitly enabled.
const DEALER_CATEGORIES_ENABLED = true;
const PARTS_MARKETPLACE_ENABLED = true;

const PLANS = {
  free: {
    carLimit: 5,
    promotionLimit: 0,
    isVerified: false,
    priority: 0
  },
  pro: {
    carLimit: 20,
    promotionLimit: 5,
    isVerified: true,
    priority: 1
  },
  plus: {
    carLimit: 50,
    promotionLimit: 15,
    isVerified: true,
    priority: 2
  },
  premium: {
    carLimit: -1, // Unlimited
    promotionLimit: -1, // Unlimited
    isVerified: true,
    priority: 3
  }
};

// Extend Database Schema for Subscription and Promotion System
// (Moved below to run after table creation)

// Core Logic for Subscription and Promotion System
function getUserPlanInfo(user: any) {
  const planName = user.plan || 'free';
  return (PLANS as any)[planName] || PLANS.free;
}

function canPostCar(user: any) {
  if (!SUBSCRIPTION_SYSTEM_ENABLED) return true;
  const plan = getUserPlanInfo(user);
  if (plan.carLimit === -1) return true;
  return (user.monthly_car_count || 0) < plan.carLimit;
}

function canPromoteCar(user: any) {
  if (!SUBSCRIPTION_SYSTEM_ENABLED) return true;
  const plan = getUserPlanInfo(user);
  if (plan.promotionLimit === -1) return true;
  return (user.promotion_usage_count || 0) < plan.promotionLimit;
}

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE,
    password TEXT,
    name TEXT,
    role TEXT DEFAULT 'user',
    is_verified INTEGER DEFAULT 0,
    verification_token TEXT,
    reset_token TEXT,
    reset_token_expires DATETIME
  );

  CREATE TABLE IF NOT EXISTS dealers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    name TEXT,
    logo TEXT,
    description TEXT,
    location TEXT,
    phone TEXT,
    whatsapp_number TEXT,
    address TEXT,
    map_location_link TEXT,
    rating REAL,
    branches_count INTEGER DEFAULT 1,
    reviews_count INTEGER DEFAULT 0,
    is_luxury INTEGER DEFAULT 0,
    latitude REAL,
    longitude REAL,
    status TEXT DEFAULT 'pending',
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS cars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    make TEXT,
    model TEXT,
    year INTEGER,
    price INTEGER,
    mileage INTEGER,
    location TEXT,
    fuel_type TEXT,
    transmission TEXT,
    description TEXT,
    images TEXT, -- JSON string array
    status TEXT DEFAULT 'available',
    views INTEGER DEFAULT 0,
    featured INTEGER DEFAULT 0,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );

  CREATE TABLE IF NOT EXISTS reels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER NOT NULL,
    video_url TEXT NOT NULL,
    caption TEXT,
    car_id INTEGER,
    views INTEGER DEFAULT 0,
    likes INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (car_id) REFERENCES cars(id)
  );

  CREATE TABLE IF NOT EXISTS favorites (
    user_id INTEGER,
    car_id INTEGER,
    PRIMARY KEY (user_id, car_id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (car_id) REFERENCES cars(id)
  );

  CREATE TABLE IF NOT EXISTS dealer_ratings (
    rating_id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    user_id INTEGER,
    rating_value INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(dealer_id, user_id),
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER,
    user_id INTEGER,
    dealer_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (car_id) REFERENCES cars(id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (dealer_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER,
    sender_id INTEGER,
    message TEXT,
    is_read INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id),
    FOREIGN KEY (sender_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS dealer_follows (
    user_id INTEGER,
    dealer_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, dealer_id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );

  CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT,
    user_id INTEGER,
    details TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS notifications (
    notification_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    type TEXT,
    message TEXT,
    is_read INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS reel_likes (
    user_id INTEGER,
    reel_id INTEGER,
    PRIMARY KEY (user_id, reel_id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (reel_id) REFERENCES reels(id)
  );

  CREATE TABLE IF NOT EXISTS dealer_branches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    name TEXT,
    address TEXT,
    map_link TEXT,
    phone TEXT,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );
`);

// Dealer categories, auto-parts marketplace: new tables only, additive to the schema above.
// Gated behind DEALER_CATEGORIES_ENABLED / PARTS_MARKETPLACE_ENABLED - see feature flags below.
db.exec(`
  CREATE TABLE IF NOT EXISTS dealer_employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    branch_id INTEGER,
    user_id INTEGER,
    role TEXT,
    permissions TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (branch_id) REFERENCES dealer_branches(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    name TEXT,
    location TEXT,
    address TEXT,
    latitude REAL,
    longitude REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );

  CREATE TABLE IF NOT EXISTS shipments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    warehouse_id INTEGER,
    reference_code TEXT,
    origin_country TEXT,
    carrier TEXT,
    status TEXT DEFAULT 'pending',
    eta DATE,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
  );

  CREATE TABLE IF NOT EXISTS shipment_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shipment_id INTEGER,
    item_type TEXT,
    car_id INTEGER,
    part_id INTEGER,
    description TEXT,
    quantity INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (shipment_id) REFERENCES shipments(id)
  );

  CREATE TABLE IF NOT EXISTS preorders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    shipment_item_id INTEGER,
    customer_user_id INTEGER,
    car_make TEXT,
    car_model TEXT,
    desired_year INTEGER,
    notes TEXT,
    status TEXT DEFAULT 'requested',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (shipment_item_id) REFERENCES shipment_items(id),
    FOREIGN KEY (customer_user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS service_centers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    branch_id INTEGER,
    name TEXT,
    address TEXT,
    phone TEXT,
    services TEXT,
    latitude REAL,
    longitude REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (branch_id) REFERENCES dealer_branches(id)
  );

  CREATE TABLE IF NOT EXISTS official_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    title TEXT,
    description TEXT,
    image TEXT,
    discount_percent INTEGER,
    valid_from DATE,
    valid_to DATE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );

  CREATE TABLE IF NOT EXISTS car_warranties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER,
    dealer_id INTEGER,
    warranty_type TEXT,
    duration_months INTEGER,
    coverage_details TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (car_id) REFERENCES cars(id),
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );

  CREATE TABLE IF NOT EXISTS parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    name TEXT,
    part_number TEXT,
    manufacturer TEXT,
    category TEXT,
    part_subtype TEXT,
    condition_status TEXT,
    images TEXT, -- JSON string array, same convention as cars.images
    price INTEGER,
    status TEXT DEFAULT 'available', -- 'available' | 'unavailable' ONLY, no quantity tracking
    delivery_supported INTEGER DEFAULT 0,
    views INTEGER DEFAULT 0,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id)
  );

  CREATE TABLE IF NOT EXISTS part_compatibility (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_id INTEGER,
    make TEXT,
    model TEXT,
    year_from INTEGER,
    year_to INTEGER,
    FOREIGN KEY (part_id) REFERENCES parts(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_id INTEGER,
    buyer_user_id INTEGER,
    status TEXT DEFAULT 'pending', -- pending | confirmed | delivered | cancelled
    delivery_method TEXT,
    delivery_address TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (dealer_id) REFERENCES dealers(id),
    FOREIGN KEY (buyer_user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER,
    part_id INTEGER,
    price_at_order INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id),
    FOREIGN KEY (part_id) REFERENCES parts(id)
  );

  CREATE TABLE IF NOT EXISTS part_number_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_number TEXT UNIQUE,
    manufacturer TEXT,
    name TEXT,
    category TEXT,
    compatible_json TEXT,
    source TEXT, -- 'ai' | 'dealer_confirmed'
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_part_compat_make_model ON part_compatibility(make, model);
  CREATE INDEX IF NOT EXISTS idx_parts_part_number ON parts(part_number);
  CREATE INDEX IF NOT EXISTS idx_parts_dealer ON parts(dealer_id);
`);

// Extend Database Schema for Subscription and Promotion System (Safely after table creation)
try { db.exec("ALTER TABLE users ADD COLUMN plan TEXT DEFAULT 'free'"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN monthly_car_count INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN promotion_usage_count INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN subscription_start DATETIME"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN subscription_end DATETIME"); } catch (e) {}
try { db.exec("ALTER TABLE cars ADD COLUMN is_promoted INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE cars ADD COLUMN promotion_expires DATETIME"); } catch (e) {}
// Bumped to end every session a user already has (logout-all, password reset).
try { db.exec("ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 0"); } catch (e) {}
// Terms of Use / Privacy Policy acceptance at registration: when (server time)
// and which version. NULL for accounts created before acceptance was recorded.
try { db.exec("ALTER TABLE users ADD COLUMN terms_accepted_at DATETIME"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN terms_version TEXT"); } catch (e) {}

try {
  db.exec("ALTER TABLE users ADD COLUMN is_verified INTEGER DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE users ADD COLUMN verification_token TEXT");
} catch (e) {}
try {
  db.exec("ALTER TABLE users ADD COLUMN reset_token TEXT");
} catch (e) {}
try {
  db.exec("ALTER TABLE users ADD COLUMN reset_token_expires DATETIME");
} catch (e) {}

try {
  db.exec("ALTER TABLE dealers ADD COLUMN latitude REAL");
} catch (e) {}
try {
  db.exec("ALTER TABLE dealers ADD COLUMN longitude REAL");
} catch (e) {}

// Migration: Add role column to users if it doesn't exist
try {
  db.exec("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'");
} catch (e) {}

try {
  db.exec("ALTER TABLE dealers ADD COLUMN status TEXT DEFAULT 'pending'");
} catch (e) {}

try {
  db.exec("ALTER TABLE reels ADD COLUMN dealer_id INTEGER");
} catch (e) {}
try {
  db.exec("ALTER TABLE reels ADD COLUMN views INTEGER DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE reels ADD COLUMN created_at DATETIME DEFAULT CURRENT_TIMESTAMP");
} catch (e) {}

// Dealer categories / auto-parts marketplace columns (additive; every existing dealer
// defaults to business_type='car_dealer', dealer_category='single' - today's behavior).
try { db.exec("ALTER TABLE dealers ADD COLUMN business_type TEXT DEFAULT 'car_dealer'"); } catch (e) {}
try { db.exec("ALTER TABLE dealers ADD COLUMN dealer_category TEXT DEFAULT 'single'"); } catch (e) {}
try { db.exec("ALTER TABLE dealers ADD COLUMN parts_specialties TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE dealers ADD COLUMN delivery_supported INTEGER DEFAULT 0"); } catch (e) {}

try { db.exec("ALTER TABLE dealer_branches ADD COLUMN manager_user_id INTEGER"); } catch (e) {}
try { db.exec("ALTER TABLE dealer_branches ADD COLUMN is_headquarters INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE dealer_branches ADD COLUMN region TEXT"); } catch (e) {}

try { db.exec("ALTER TABLE cars ADD COLUMN branch_id INTEGER"); } catch (e) {}

try { db.exec("ALTER TABLE conversations ADD COLUMN part_id INTEGER"); } catch (e) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN item_type TEXT DEFAULT 'car'"); } catch (e) {}

// OTP verification tables (registration, forgot-password, change-email)
initOtpService(db, (delivered) => monitoring.recordEmailResult(delivered));
setInterval(clearExpiredOtps, 15 * 60 * 1000);

// Uploaded-file bookkeeping (per-dealer storage quota, cleanup of abandoned uploads).
ensureMediaSchema(db);
const mediaLimits = mediaLimitsFromEnv();

// Daily backups (services/backup.ts), and what /api/health and alerts watch.
const backups = createBackupSchedule(
  db,
  { databasePath: config.databasePath, uploadsDir: config.uploadsDir, backupRoot: automaticBackupRoot(config.databasePath) },
  (reason) => void monitoring.alert("backup", reason)
);
// Encrypted copies outside Railway (services/r2Backup.ts), once R2 is set up.
const r2Backups = config.r2 && createR2Schedule({
  store: createObjectStore(config.r2),
  encryptionKey: config.r2.encryptionKey,
  workDir: path.join(automaticBackupRoot(config.databasePath), "..", ".r2-check"),
  // Retries on the same day use the same local backup, so they never push out older ones.
  makeBackup: (now) => backups.current((createdAt) => backupDay(createdAt) === backupDay(now), now),
  onFailure: (reason) => void monitoring.alert("offsite", reason),
});
const alertEmail = config.alertEmail;
const monitoring = createMonitoring({
  checkDatabase: () => db.prepare("SELECT 1").get(),
  freeBytes: () => freeBytes(path.dirname(config.databasePath)),
  // Uploads pause at the minimum; this warns well before that.
  lowStorageBytes: mediaLimits.minFreeBytes * 2,
  lastBackupAt: config.autoBackups ? backups.lastBackupAt : undefined,
  offsiteState: r2Backups ? r2Backups.state : config.r2Misconfigured ? () => "misconfigured" : undefined,
  sendAlertEmail: alertEmail ? (subject, text) => sendAlertEmail(alertEmail, subject, text) : undefined,
});
const runHourlyChecks = async () => {
  try {
    monitoring.checkStorage();
  } catch (e) {
    console.error("[monitoring] storage check failed:", e);
  }
  if (config.autoBackups) await backups.runIfDue();
  if (r2Backups) await r2Backups.runIfDue();
};
// The first run waits a little so it never slows down a start.
setTimeout(runHourlyChecks, config.backupDelayMs).unref();
setInterval(runHourlyChecks, 60 * 60 * 1000).unref();
// Photos and videos uploaded for a form that was never saved are removed after
// 48 hours (only files recorded since this bookkeeping exists).
const pruneAbandonedUploads = () => {
  try {
    const removed = pruneUnattachedUploads(db, config.uploadsDir);
    if (removed > 0) console.log(`[media] removed ${removed} abandoned upload(s)`);
  } catch (e) {
    console.error("[media] cleanup of abandoned uploads failed:", e);
  }
};
pruneAbandonedUploads();
setInterval(pruneAbandonedUploads, 6 * 60 * 60 * 1000).unref();

// Seed Data if empty
const dealerCount = db.prepare("SELECT COUNT(*) as count FROM dealers").get() as { count: number };
const carCount = db.prepare("SELECT COUNT(*) as count FROM cars").get() as { count: number };

const memberCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role != 'super_admin'").get() as { count: number };

// An empty database in production is either a first launch or a sign that the
// persistent volume is not attached (which would silently replace the live
// catalogue with nothing). Starting empty therefore has to be an explicit choice.
if (config.isProduction && !config.seedDemoDataConfigured && dealerCount.count === 0 && carCount.count === 0 && memberCount.count === 0) {
  console.error(
    `The database at ${config.databasePath} is empty. If this is not a first launch, the persistent volume is ` +
    "probably not mounted. Otherwise set SEED_DEMO_DATA=true to load the demo dealers and cars, or " +
    "SEED_DEMO_DATA=false to start with an empty catalogue."
  );
  process.exit(1);
}

// Demo content is opt-in (SEED_DEMO_DATA=true) and only ever written into a
// database that has no dealers, cars or member accounts.
// Startup never deletes rows: an existing database is always left as it is.
if (config.seedDemoData && dealerCount.count === 0 && carCount.count === 0 && memberCount.count === 0) {
  console.log("SEED_DEMO_DATA: seeding demo dealers and cars...");

  const insertUser = db.prepare("INSERT INTO users (email, password, name, role, is_verified) VALUES (?, ?, ?, ?, 1)");

  // Demo dealer accounts get a random password nobody knows; they exist only
  // to own the demo listings. Admin access comes from ADMIN_EMAIL/ADMIN_PASSWORD.

  const dealer1User = insertUser.run("info@unitedmotors-eg.com", unusablePasswordHash(), "المتحدة للسيارات", "dealer").lastInsertRowid;
  const dealer2User = insertUser.run("sales@alnasrauto-eg.com", unusablePasswordHash(), "مركز النصر للسيارات", "dealer").lastInsertRowid;
  const dealer3User = insertUser.run("contact@rotanamotors-eg.com", unusablePasswordHash(), "روتانا موتورز الفاخرة", "dealer").lastInsertRowid;
  const dealer4User = insertUser.run("info@alexandria-auto-eg.com", unusablePasswordHash(), "الإسكندرية أوتو", "dealer").lastInsertRowid;

  const insertDealer = db.prepare("INSERT INTO dealers (user_id, name, logo, description, location, phone, whatsapp_number, rating, branches_count, reviews_count, is_luxury, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const d1 = insertDealer.run(dealer1User, "المتحدة للسيارات", "https://api.dicebear.com/7.x/initials/svg?seed=United%20Motors&backgroundColor=065f46", "معرض متخصص في السيارات الأوروبية والاقتصادية بخبرة تمتد لأكثر من 10 سنوات في السوق المصري.", "التجمع الخامس، القاهرة الجديدة", "+20 100 123 4567", "+20 100 123 4567", 4.6, 2, 0, 0, 'active').lastInsertRowid;
  const d2 = insertDealer.run(dealer2User, "مركز النصر للسيارات", "https://api.dicebear.com/7.x/initials/svg?seed=Al%20Nasr%20Auto&backgroundColor=1a4d3e", "معرض سيارات مستعملة وجديدة بأسعار تنافسية وضمان على كل سياراتنا.", "مدينة نصر، القاهرة", "+20 101 234 5678", "+20 101 234 5678", 4.4, 1, 0, 0, 'active').lastInsertRowid;
  const d3 = insertDealer.run(dealer3User, "روتانا موتورز الفاخرة", "https://api.dicebear.com/7.x/initials/svg?seed=Rotana%20Motors&backgroundColor=92400e", "معرض متخصص في السيارات الفاخرة والنادرة لعملائنا المميزين.", "الشيخ زايد، الجيزة", "+20 122 345 6789", "+20 122 345 6789", 4.9, 3, 0, 1, 'active').lastInsertRowid;
  const d4 = insertDealer.run(dealer4User, "الإسكندرية أوتو", "https://api.dicebear.com/7.x/initials/svg?seed=Alexandria%20Auto&backgroundColor=1e3a8a", "معرض سيارات موثوق يخدم عملاء الإسكندرية والمناطق المجاورة منذ عام 2015.", "سموحة، الإسكندرية", "+20 111 456 7890", "+20 111 456 7890", 4.3, 1, 0, 0, 'active').lastInsertRowid;
  db.prepare("UPDATE dealers SET status = 'active' WHERE id IN (?, ?, ?, ?)").run(d1, d2, d3, d4);

  const insertCar = db.prepare("INSERT INTO cars (dealer_id, make, model, year, price, mileage, location, fuel_type, transmission, description, images, featured) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  insertCar.run(d1, "BMW", "320i", 2022, 2450000, 18000, "التجمع الخامس، القاهرة الجديدة", "بنزين", "Automatic", "بي إم دبليو 320i موديل 2022 باللون الأسود، فبريكا بالكامل، صيانة توكيل، اقتصادية في استهلاك الوقود وأداء رياضي ممتاز.", JSON.stringify(["https://images.unsplash.com/photo-1580273916550-e323be2ae537?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1600268330186-76564be81357?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d1, "Kia", "Sportage", 2017, 970000, 85000, "السادس من أكتوبر، الجيزة", "بنزين", "Automatic", "كيا سبورتاج 2017 دفع رباعي، اللون فضي، حالة ممتازة، مناسبة للعائلات والاستخدام اليومي، فحص كامل متاح.", JSON.stringify(["https://images.unsplash.com/photo-1688893288248-3338b8491a46?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1688893287874-ac7fbd686c24?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d2, "Mercedes-Benz", "C200", 2021, 2850000, 32000, "مدينة نصر، القاهرة", "بنزين", "Automatic", "مرسيدس C200 موديل 2021 باللون الأبيض اللؤلؤي، فل كامل، إطارات جديدة، صيانة دورية بالوكيل.", JSON.stringify(["https://images.unsplash.com/photo-1714873383875-58cb3fa5f5e1?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1584936684506-c3a7086e8212?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d2, "Toyota", "Corolla", 2020, 780000, 45000, "مدينة نصر، القاهرة", "بنزين", "Automatic", "تويوتا كورولا 2020 اللون فضي، اقتصادية وموفرة للوقود، صيانة دورية منتظمة، جاهزة للمعاينة في القاهرة.", JSON.stringify(["https://images.unsplash.com/photo-1638618164682-12b986ec2a75?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1626072557464-90403d788e8d?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d2, "Hyundai", "Elantra", 2022, 850000, 21000, "مدينة نصر، القاهرة", "بنزين", "Automatic", "هيونداي إلنترا 2022 اللون أبيض، سيارة عائلية مريحة وواسعة، حساسات خلفية وشاشة تعمل باللمس.", JSON.stringify(["https://images.unsplash.com/photo-1643142314913-0cf633d9bbb5?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1777175013302-eaf4b3ef785a?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d3, "Rolls-Royce", "Ghost", 2023, 24500000, 3000, "الشيخ زايد، الجيزة", "بنزين", "Automatic", "رولز رويس غوست 2023 اللون أسود، فبريكا بالكامل، سقف نجوم، تصميم فاخر استثنائي.", JSON.stringify(["https://images.unsplash.com/photo-1624804269473-828dcc30a210?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1696233016084-30c8345d85ff?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d3, "Bentley", "Continental GT", 2022, 18200000, 8000, "الشيخ زايد، الجيزة", "بنزين", "Automatic", "بنتلي كونتيننتال جي تي 2022 اللون رمادي، فرش مولينر الجلدي الفاخر، أداء رياضي بمواصفات فائقة الفخامة.", JSON.stringify(["https://images.unsplash.com/photo-1609679605571-4323e084c314?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1471289549423-04adaecfa1f1?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d4, "Audi", "A6", 2019, 1950000, 60000, "سموحة، الإسكندرية", "بنزين", "Automatic", "أودي A6 موديل 2019 اللون رصاصي، فبريكا، فرش جلد، صيانة بالوكيل، تصميم أنيق وأداء قوي.", JSON.stringify(["https://images.unsplash.com/photo-1561924563-d9ad0f32b23f?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1615715070496-d85daab3618d?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d4, "Chevrolet", "Optra", 2016, 320000, 110000, "سموحة، الإسكندرية", "بنزين", "Manual", "شيفروليه أوبترا 2016 اللون فضي، قير عادي (مانيوال)، اقتصادية جدًا ومناسبة للاستخدام اليومي.", JSON.stringify(["https://images.unsplash.com/photo-1604945417112-07c84e9a21fa?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1673769615853-59ecd9965fad?q=80&w=1200&auto=format&fit=crop"]), 0);
  insertCar.run(d4, "MG", "ZS", 2023, 890000, 5000, "سموحة، الإسكندرية", "بنزين", "Automatic", "إم جي ZS موديل 2023 اللون أبيض، SUV مدمجة، كاميرا خلفية وشاشة لمس، ضمان ساري من الوكيل.", JSON.stringify(["https://images.unsplash.com/photo-1615887110697-0819ec23465f?q=80&w=1200&auto=format&fit=crop", "https://images.unsplash.com/photo-1642345810417-eecf7dda339b?q=80&w=1200&auto=format&fit=crop"]), 0);

  const insertReel = db.prepare("INSERT INTO reels (dealer_id, car_id, video_url, caption) VALUES (?, ?, ?, ?)");
  insertReel.run(d1, 1, "https://assets.mixkit.co/videos/preview/mixkit-fast-car-driving-on-a-highway-at-night-34505-large.mp4", "بي إم دبليو 320i جاهزة للمعاينة 🚗");
  insertReel.run(d3, 6, "https://assets.mixkit.co/videos/preview/mixkit-white-car-driving-on-a-winding-road-in-the-mountains-34504-large.mp4", "رولز رويس غوست في أبهى صورها 🏎️");
}

// Dealers stay 'pending' until an admin approves them (PUT /api/admin/dealers/:id/approve);
// startup must never change a dealer's status.

{
  const { admin: adminResult, revoked } = bootstrapAccounts(db, config);
  if (revoked > 0) console.warn(`[accounts] Disabled the passwords of ${revoked} legacy seed account(s).`);
  if (adminResult === "created") console.log("[accounts] Created the administrator account from ADMIN_EMAIL.");
  if (adminResult === "reset") console.log("[accounts] Administrator password reset from ADMIN_PASSWORD.");
  const adminCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'super_admin'").get() as { count: number };
  if (adminCount.count === 0) {
    console.warn("[accounts] No administrator account exists. Set ADMIN_EMAIL and ADMIN_PASSWORD to create one.");
  }
}

async function startServer() {
  console.log("Starting server initialization...");
  const app = express();
  const server = createServer(app);
  const PORT = config.port;
  const JWT_SECRET = config.jwtSecret;

  // Behind a platform proxy the client IP is in X-Forwarded-For; without this
  // every visitor would share one rate-limit bucket.
  app.set("trust proxy", config.trustProxy);
  useClientAddress(app, config.clientIpHeader);
  // Query strings here are flat (?q=, ?type=, ?status=). Node's own parser
  // handles them and keeps the qs version Express 4 pins (with open advisories)
  // off the request path.
  app.set("query parser", "simple");

  // `tv` ties a token to the user's current token_version, so sessions can be
  // revoked at once (logout-all, password change or reset, ban, suspension,
  // deletion): every request re-checks it. Tokens last 7 days, and the
  // clients renew theirs through /api/auth/refresh when they start, so an
  // active user is not signed out mid-use.
  const TOKEN_LIFETIME = "7d";
  const signToken = (user: any, dealerId: any) =>
    jwt.sign(
      { id: user.id, email: user.email, name: user.name, role: user.role, dealerId, tv: user.token_version || 0 },
      JWT_SECRET,
      { expiresIn: TOKEN_LIFETIME }
    );

  const normalizeEmail = (value: unknown): string | false =>
    typeof value === "string" ? validator.normalizeEmail(value) : false;

  // Gemini client stays server-side only - never expose the key to the browser.
  // GEMINI_API_KEY is the canonical name; the others are accepted for backward
  // compatibility with how the key may have been named in an existing deployment
  // (e.g. a Railway variable set up before this name was settled on).
  const GEMINI_KEY =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GEMINI_KEY ||
    process.env["souq-cars-ai"];
  const genAI = GEMINI_KEY ? new GoogleGenAI({ apiKey: GEMINI_KEY }) : null;
  console.log("[AI] Gemini key resolved:", !!GEMINI_KEY, "-> genAI client:", !!genAI);

  console.log(`Configuring server on port ${PORT}...`);

  // Multer configuration for video uploads
  const uploadDir = path.join(config.uploadsDir, "reels");
  const carImagesDir = path.join(config.uploadsDir, "cars");
  const partImagesDir = path.join(config.uploadsDir, "parts");

  [uploadDir, carImagesDir, partImagesDir].forEach(dir => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });

  // Stored names are generated here; the extension comes from the accepted
  // content type, never from the client's file name (a "photo" named x.html
  // would otherwise be served back as a web page from this site).
  const VIDEO_EXT: Record<string, string> = { "video/mp4": ".mp4", "video/quicktime": ".mov" };
  const IMAGE_EXT: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
  const storedName = (prefix: string, ext: string) => `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`;
  /** Names a file and remembers its path on the request, so a half-written file can be found and removed. */
  const nameFor = (req: any, dir: string, prefix: string, ext: string) => {
    const name = storedName(prefix, ext);
    (req.uploadPaths ??= []).push(path.join(dir, name));
    return name;
  };

  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
      cb(null, nameFor(req, uploadDir, "reel", VIDEO_EXT[file.mimetype] || ".mp4"));
    },
  });

  const carImageStorage = multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, carImagesDir);
    },
    filename: (req, file, cb) => {
      cb(null, nameFor(req, carImagesDir, "car", IMAGE_EXT[file.mimetype] || ".jpg"));
    },
  });

  // Small multipart envelopes: no stray fields, no huge field names or values.
  const multipartLimits = { fields: 5, fieldNameSize: 100, fieldSize: 1024, parts: 15 };

  const upload = multer({
    storage: storage,
    limits: { ...multipartLimits, fileSize: MAX_VIDEO_BYTES, files: 1 },
    fileFilter: (req, file, cb) => {
      const allowedTypes = [".mp4", ".mov"];
      const ext = path.extname(file.originalname).toLowerCase();
      if (allowedTypes.includes(ext) && VIDEO_EXT[file.mimetype]) {
        cb(null, true);
      } else {
        cb(new Error("Only .mp4 and .mov formats are allowed"));
      }
    },
  });

  const uploadCarImages = multer({
    storage: carImageStorage,
    limits: { ...multipartLimits, fileSize: MAX_IMAGE_BYTES, files: 10 },
    fileFilter: (req, file, cb) => {
      if (IMAGE_EXT[file.mimetype]) {
        cb(null, true);
      } else {
        cb(new Error("Only .jpg, .png and .webp formats are allowed"));
      }
    },
  });

  /** Every file multer wrote for this request (on success or failure). */
  const writtenFiles = (req: any): string[] => {
    const files: any[] = [];
    if (req.file) files.push(req.file);
    if (Array.isArray(req.files)) files.push(...req.files);
    return [...new Set([...files.map((f) => f.path), ...(req.uploadPaths || [])].filter(Boolean))];
  };

  /**
   * Runs before multer, so a refused request never writes a byte: the caller
   * must be a dealer whose showroom is active or awaiting approval, and the
   * dealer's quota and the volume's free space must allow more uploads.
   */
  const mediaGate = (req: any, res: any, next: any) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can upload media" });
    const dealer = db.prepare("SELECT id, status FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer || !["active", "pending"].includes(dealer.status)) {
      return res.status(403).json({ error: "Only dealers can upload media" });
    }
    const declared = Number(req.headers["content-length"]) || 0;
    const refusal = storageRefusal(db, config.uploadsDir, mediaLimits, dealer.id, declared);
    if (refusal) return res.status(413).json({ error: refusal });
    req.mediaDealerId = dealer.id;
    next();
  };

  /**
   * Runs a multer middleware, then checks every stored file's real bytes.
   * Whatever goes wrong (multer error, interrupted upload, wrong content,
   * quota), every file written for this request is removed again.
   */
  const receiveFiles = (middleware: any, check: (head: Buffer, file: any) => boolean, invalidMessage: string) =>
    (req: any, res: any, next: any) => {
      let finished = false;
      // A client that disconnects mid-upload: drop what was written, including
      // a file still being written (removed once its stream has let go).
      req.on("close", () => {
        if (finished || req.complete) return;
        const partial = writtenFiles(req);
        removeQuietly(partial);
        setTimeout(() => removeQuietly(partial), 1000).unref();
      });
      middleware(req, res, (err: any) => {
        finished = true;
        const files = writtenFiles(req);
        const fail = (status: number, error: string) => {
          removeQuietly(files);
          res.status(status).json({ error });
        };
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_COUNT") return fail(400, "Maximum 10 images allowed");
          if (err.code === "LIMIT_FILE_SIZE") return fail(413, "File is too large");
          return fail(400, `Upload error: ${err.message}`);
        }
        if (err) return fail(400, err.message || "Upload failed");
        try {
          for (const f of [req.file, ...(Array.isArray(req.files) ? req.files : [])].filter(Boolean)) {
            if (!check(readHead(f.path), f)) return fail(400, invalidMessage);
          }
        } catch {
          return fail(400, invalidMessage);
        }
        const total = [req.file, ...(Array.isArray(req.files) ? req.files : [])].filter(Boolean).reduce((n: number, f: any) => n + f.size, 0);
        const refusal = storageRefusal(db, config.uploadsDir, mediaLimits, req.mediaDealerId, total);
        if (refusal) return fail(413, refusal);
        next();
      });
    };

  // Requests without an Origin header (the mobile apps, server-to-server) are
  // not subject to CORS. Browsers: the site itself is same-origin; other
  // origins must be listed in CORS_ORIGINS. Outside production any origin is
  // accepted so local tools keep working.
  app.use(cors({
    origin: config.isProduction ? (config.corsOrigins.length > 0 ? config.corsOrigins : false) : true,
  }));

  // Health for the hosting platform and monitors (services/monitoring.ts):
  // 503 only when the database cannot be used.
  app.get("/api/health", (req, res) => {
    const { httpStatus, body } = monitoring.health();
    res.status(httpStatus).set("Cache-Control", "no-store").json(body);
  });
  app.use((req, res, next) => {
    res.on("finish", () => {
      if (res.statusCode >= 500) monitoring.recordServerError();
    });
    next();
  });
  // Security headers. The Content-Security-Policy lists exactly what the
  // website loads: its own bundle, reCAPTCHA, Google Fonts, and images or
  // videos over https (listings may point at older external photos). It is
  // production-only because the development server injects inline scripts.
  app.use(helmet({
    contentSecurityPolicy: config.isProduction
      ? {
          useDefaults: false,
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
            imgSrc: ["'self'", "data:", "blob:", "https:"],
            mediaSrc: ["'self'", "blob:", "https:"],
            connectSrc: ["'self'", "https://www.google.com/recaptcha/"],
            frameSrc: ["https://www.google.com/recaptcha/", "https://recaptcha.google.com/recaptcha/"],
            frameAncestors: ["'none'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            upgradeInsecureRequests: [],
          },
        }
      : false,
    // The site is never shown inside another site's frame (clickjacking).
    xFrameOptions: { action: "deny" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  }));
  app.use(xss());
  // Body size by purpose: JSON is small everywhere except the few routes that
  // still accept an inline image (website logo at sign-up, older website
  // listing forms, AI photo search). Files go through multipart uploads.
  const LARGE_JSON_ROUTES = [
    /^\/api\/auth\/register$/,
    /^\/api\/dealer\/profile$/,
    /^\/api\/cars(\/\d+)?$/,
    /^\/api\/parts(\/\d+)?$/,
    /^\/api\/parts\/(recognize-image|image-search|recognize-barcode)$/,
    /^\/api\/official\/offers$/,
  ];
  const smallJson = express.json({ limit: "1mb" });
  const largeJson = express.json({ limit: "12mb" });
  app.use((req, res, next) => (LARGE_JSON_ROUTES.some((r) => r.test(req.path)) ? largeJson : smallJson)(req, res, next));
  app.use(express.urlencoded({ limit: "100kb", extended: true }));
  
  // Rate limiting for auth routes
  const authLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: config.authRateLimitMax, // 5 requests per minute (not overridable in production)
    message: { error: "Too many requests" },
    standardHeaders: true,
    legacyHeaders: false,
  });

  // AI search: every request may call Gemini (paid), so it is limited per IP:
  // per minute, per hour, and at most a couple of requests in flight at once.
  // The limits can be lowered or raised with AI_RATE_LIMIT_PER_MINUTE and
  // AI_RATE_LIMIT_PER_HOUR; messages are capped at AI_MAX_MESSAGE_CHARS.
  const envInt = (name: string, fallback: number) => {
    const n = Number((process.env[name] || "").trim());
    return Number.isInteger(n) && n > 0 ? n : fallback;
  };
  const AI_MAX_MESSAGE_CHARS = 500;
  const aiTooMany = { error: "طلبات كثيرة، حاول مرة أخرى بعد قليل" };
  const aiPerMinute = rateLimit({ windowMs: 60 * 1000, max: envInt("AI_RATE_LIMIT_PER_MINUTE", 10), message: aiTooMany, standardHeaders: true, legacyHeaders: false });
  const aiPerHour = rateLimit({ windowMs: 60 * 60 * 1000, max: envInt("AI_RATE_LIMIT_PER_HOUR", 60), message: aiTooMany, standardHeaders: true, legacyHeaders: false });
  const aiInFlight = new Map<string, number>();
  const aiConcurrency = (req: any, res: any, next: any) => {
    const key = String(req.ip);
    const running = aiInFlight.get(key) || 0;
    if (running >= 2) return res.status(429).json(aiTooMany);
    aiInFlight.set(key, running + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const left = (aiInFlight.get(key) || 1) - 1;
      if (left <= 0) aiInFlight.delete(key); else aiInFlight.set(key, left);
    };
    res.on("finish", release);
    res.on("close", release);
    next();
  };
  /** The trimmed message, or sends a 400 and returns null (empty, not text, or too long). */
  const aiMessage = (req: any, res: any): string | null => {
    const raw = req.body?.message;
    const message = typeof raw === "string" ? raw.trim() : "";
    if (!message) {
      res.status(400).json({ error: "الرسالة مطلوبة" });
      return null;
    }
    if (message.length > AI_MAX_MESSAGE_CHARS) {
      res.status(400).json({ error: `الرسالة طويلة جدًا (الحد الأقصى ${AI_MAX_MESSAGE_CHARS} حرف)` });
      return null;
    }
    return message;
  };
  const aiGuards = [aiPerMinute, aiPerHour, aiConcurrency];

  // reCAPTCHA verification helper
  const verifyRecaptcha = async (token: string) => {
    const secret = process.env.RECAPTCHA_SECRET;
    if (!secret) return true; // Skip if no secret is set (for development)
    
    try {
      const response = await fetch("https://www.google.com/recaptcha/api/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `secret=${secret}&response=${token}`,
      });
      const data = await response.json() as any;
      return data.success;
    } catch (e) {
      console.error("reCAPTCHA verification failed:", e);
      return false;
    }
  };

  // Uploaded files are only ever images and videos: even if one were not,
  // the browser may not run it or let it act as a page of this site.
  app.use("/uploads", express.static(config.uploadsDir, {
    dotfiles: "deny",
    index: false,
    setHeaders: (res) => res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; sandbox"),
  }));

  // Auth Middleware
  const authenticate = (req: any, res: any, next: any) => {
    const token = req.headers.authorization?.split(" ")[1];
    if (!token) return res.status(401).json({ error: "Unauthorized" });
    let decoded: any;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    // A valid signature is not enough: the account must still exist, be
    // verified, not banned or suspended, and the token must not predate a
    // logout-all / password reset. Role comes from the database, not the token.
    const account = db.prepare(
      "SELECT id, email, name, role, is_verified, COALESCE(token_version, 0) as token_version FROM users WHERE id = ?"
    ).get(decoded?.id) as any;
    if (!account || (decoded.tv || 0) !== account.token_version || account.is_verified === 0) {
      return res.status(401).json({ error: "Invalid or expired token" });
    }
    const blocked = accountBlockReason(db, account);
    if (blocked) return res.status(401).json({ error: blocked, accountBlocked: true });

    req.user = { ...decoded, email: account.email, name: account.name, role: account.role };
    next();
  };

  const isAdmin = (req: any, res: any, next: any) => {
    if (req.user?.role !== 'super_admin') {
      return res.status(403).json({ error: "Access Denied. Admins only." });
    }
    next();
  };

  // Dealer-category routers (multi-branch/chain/importer/official-agent dashboards).
  // Ship dark behind DEALER_CATEGORIES_ENABLED - mounting them has zero effect on any
  // existing route, since these paths don't overlap with anything already registered.
  if (DEALER_CATEGORIES_ENABLED) {
    app.use("/api/dealer", createDealerCategoryRouter({ db, authenticate }));
    app.use("/api/importer", createImporterRouter({ db, authenticate }));
    app.use("/api/official", createOfficialAgentRouter({ db, authenticate }));
  }

  const logActivity = (action: string, userId: number, details: string) => {
    try {
      db.prepare("INSERT INTO activity_log (action, user_id, details) VALUES (?, ?, ?)").run(action, userId, details);
    } catch (e) {
      console.error("Failed to log activity:", e);
    }
  };

  const createNotification = (userId: number, type: string, message: string) => {
    try {
      db.prepare("INSERT INTO notifications (user_id, type, message) VALUES (?, ?, ?)").run(userId, type, message);
    } catch (e) {
      console.error("Failed to create notification:", e);
    }
  };

  // Featured logic: luxury brands or price >= 5,000,000
  const LUXURY_BRANDS = ["porsche", "ferrari", "lamborghini", "rolls-royce", "bentley", "aston martin", "mclaren", "maserati", "bugatti", "maybach"];
  const isFeaturedListing = (make: string, price: number) => (LUXURY_BRANDS.includes(make.toLowerCase()) || price >= 5000000 ? 1 : 0);

  /** A reel video this server stored, uploaded by this dealer (or recorded before uploads had owners). */
  const ownUploadedReel = (url: unknown, dealerId: number): url is string => {
    if (!isUploadedReelUrl(url)) return false;
    const file = uploadedPath(config.uploadsDir, url);
    if (!file || !fs.existsSync(file)) return false;
    const owner = fileOwner(db, url);
    return owner === null || owner === dealerId;
  };

  /** Account erasure (services/accountDeletion.ts) plus this server's file bookkeeping. */
  const closeAccount = (userId: number) => {
    const { dealerId, removedFiles } = eraseAccount(db, userId, config.uploadsDir);
    if (dealerId !== null) db.prepare("DELETE FROM media_files WHERE dealer_id = ?").run(dealerId);
    return removedFiles;
  };

  /**
   * Deletes a listing and everything hanging off it in one transaction, then
   * removes its photos and reel videos once nothing else references them.
   */
  const deleteCar = (carId: number) => {
    const files: string[] = [];
    db.transaction(() => {
      const car = db.prepare("SELECT images FROM cars WHERE id = ?").get(carId) as any;
      if (!car) return;
      files.push(...parseImageList(car.images));
      for (const r of db.prepare("SELECT video_url FROM reels WHERE car_id = ?").all(carId) as any[]) files.push(r.video_url);
      db.prepare("DELETE FROM favorites WHERE car_id = ?").run(carId);
      db.prepare("DELETE FROM reel_likes WHERE reel_id IN (SELECT id FROM reels WHERE car_id = ?)").run(carId);
      db.prepare("DELETE FROM car_warranties WHERE car_id = ?").run(carId);
      db.prepare("DELETE FROM reels WHERE car_id = ?").run(carId);
      const conversations = db.prepare("SELECT id FROM conversations WHERE car_id = ?").all(carId) as any[];
      for (const c of conversations) db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(c.id);
      db.prepare("DELETE FROM conversations WHERE car_id = ?").run(carId);
      db.prepare("UPDATE shipment_items SET car_id = NULL WHERE car_id = ?").run(carId);
      db.prepare("DELETE FROM cars WHERE id = ?").run(carId);
    })();
    releaseFiles(db, config.uploadsDir, files);
  };

  // Cooldown system
  const lastAction = new Map<string, number>();
  const COOLDOWN_MAX_MS = 10 * 60 * 1000;
  // Entries older than any cooldown are dropped, so the map cannot grow without bound.
  setInterval(() => {
    const cutoff = Date.now() - COOLDOWN_MAX_MS;
    for (const [key, at] of lastAction) if (at < cutoff) lastAction.delete(key);
  }, COOLDOWN_MAX_MS).unref();
  const cooldownMiddleware = (actionName: string, seconds: number) => (req: any, res: any, next: any) => {
    const userId = req.user?.id || req.ip;
    const key = `${actionName}:${userId}`;
    const now = Date.now();
    const previous = lastAction.get(key);
    if (previous !== undefined && now - previous < seconds * 1000) {
      return res.status(429).json({ error: "Too many requests. Please wait." });
    }
    // Reserved now (so parallel requests wait too), released again if the
    // request is refused: fixing a rejected form must not cost a cooldown.
    lastAction.set(key, now);
    res.on("finish", () => {
      if (res.statusCode >= 400 && lastAction.get(key) === now) {
        if (previous === undefined) lastAction.delete(key);
        else lastAction.set(key, previous);
      }
    });
    next();
  };

  // Auto-parts marketplace routers. Ship dark behind PARTS_MARKETPLACE_ENABLED.
  // partsOrders is mounted BEFORE parts: parts.ts declares a catch-all GET /:id
  // (public part detail) that would otherwise shadow partsOrders' GET /orders and
  // GET /my-orders single-segment routes at this same /api/parts base path - Express
  // resolves routers in mount order, so the more specific router must come first.
  if (PARTS_MARKETPLACE_ENABLED) {
    app.use("/api/parts", createPartsOrdersRouter({ db, authenticate }));
    app.use("/api/parts", createPartsRouter({ db, authenticate, genAI, cooldownMiddleware, media: { uploadsDir: config.uploadsDir, limits: mediaLimits } }));
  }

  // Reporting objectionable content, blocking accounts and the admin review
  // queue (routes/moderation.ts).
  app.use("/api", createModerationRouter({ db, authenticate, isAdmin, uploadsDir: config.uploadsDir, logActivity }));

  // Shared helper: fetch all active-dealer cars with images parsed (used by /api/cars and /api/search)
  // Favourites are counted once for all listings. Counted per listing, each
  // count read the whole favourites table (its key starts with the user), so
  // every page and search slowed down as people saved more cars.
  const getActiveCars = (): any[] => {
    const cars = db.prepare(`
      SELECT
        cars.*,
        dealers.name as dealer_name,
        dealers.logo as dealer_logo,
        dealers.location as dealer_location,
        dealers.user_id as dealer_user_id,
        dealers.rating as dealer_rating,
        COALESCE(users.plan, 'free') as user_plan,
        COALESCE(saved.total, 0) as favorites_count
      FROM cars
      JOIN dealers ON cars.dealer_id = dealers.id
      LEFT JOIN users ON dealers.user_id = users.id
      LEFT JOIN (SELECT car_id, COUNT(*) AS total FROM favorites GROUP BY car_id) AS saved ON saved.car_id = cars.id
      WHERE dealers.status = 'active' AND cars.status != 'hidden'
      ORDER BY
        (CASE WHEN ? THEN cars.is_promoted ELSE 0 END) DESC,
        (CASE WHEN ? THEN
          CASE COALESCE(users.plan, 'free')
            WHEN 'premium' THEN 3
            WHEN 'plus' THEN 2
            WHEN 'pro' THEN 1
            ELSE 0
          END
        ELSE 0 END) DESC,
        cars.featured DESC,
        cars.createdAt DESC,
        cars.views DESC
    `).all(SUBSCRIPTION_SYSTEM_ENABLED ? 1 : 0, SUBSCRIPTION_SYSTEM_ENABLED ? 1 : 0);
    return cars.map((c: any) => ({ ...presentCar(c), featured: !!c.featured }));
  };

  // API Routes
  app.get("/api/cars", (req, res) => {
    res.json(getActiveCars());
  });

  app.get("/api/cars/:id", (req, res) => {

    const car = db.prepare(`
      SELECT cars.*, dealers.name as dealer_name, dealers.logo as dealer_logo, dealers.location as dealer_location, dealers.phone as dealer_phone, dealers.whatsapp_number as dealer_whatsapp, dealers.user_id as dealer_user_id
      FROM cars 
      JOIN dealers ON cars.dealer_id = dealers.id
      WHERE cars.id = ?
    `).get(req.params.id) as any;
    if (!car || car.status === 'hidden') return res.status(404).json({ error: "Car not found" });
    // Listings of dealers who are not (or no longer) approved are not public.
    const owner = db.prepare("SELECT status FROM dealers WHERE id = ?").get(car.dealer_id) as any;
    if (!owner || owner.status !== 'active') return res.status(404).json({ error: "Car not found" });

    // Increment views (only for listings that are actually shown)
    try {
      db.prepare("UPDATE cars SET views = views + 1 WHERE id = ?").run(req.params.id);
    } catch (e) {
      console.error("Failed to increment views:", e);
    }

    res.json({ ...presentCar(car), featured: !!car.featured });
  });

  // Arabic-aware search: typo tolerant, understands price/city/transmission/fuel/body-type
  // phrases, ranks results, and falls back to relaxed/suggested results instead of nothing.
  app.get("/api/search", (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const cars = getActiveCars();
    const outcome = searchCars(cars, q);
    res.json({
      results: outcome.cars,
      count: outcome.cars.length,
      noExactMatch: outcome.noExactMatch,
      emptyQuery: outcome.emptyQuery,
      parsed: outcome.parsed,
    });
  });

  // Deterministic (no-LLM) reply used whenever Gemini is unavailable or fails,
  // so AI Search stays usable even without GEMINI_API_KEY configured in production.
  const buildDeterministicReply = (outcome: ReturnType<typeof searchCars>) => {
    if (outcome.emptyQuery) {
      return "اسألني عن أي سيارة، مثلاً: \"كيا سبورتاج\"، \"BMW موديل 2022\" أو \"عربية أوتوماتيك أقل من مليون جنيه\".";
    }
    if (outcome.cars.length === 0) {
      return "للأسف مفيش سيارات متاحة دلوقتي تطابق طلبك. جرّب تغيّر الميزانية أو الموديل، أو تصفح أحدث السيارات المعروضة.";
    }
    if (outcome.noExactMatch) {
      return `مفيش نتيجة مطابقة تمامًا لطلبك، بس دي أقرب ${Math.min(outcome.cars.length, 6)} سيارات ممكن تعجبك:`;
    }
    return `لقيت لك ${outcome.cars.length} سيارة تناسب طلبك:`;
  };

  // ---------- Conversational AI agent: intent classification + entity memory ----------

  interface ChatSlots {
    make?: string;
    model?: string;
    generation?: string;
    year?: number;
    minPrice?: number;
    maxPrice?: number;
    city?: string;
    bodyType?: string;
    condition?: string;
    fuelType?: string;
    seats?: number;
    transmission?: string;
    countryOfOrigin?: string;
  }

  const CHAT_INTENTS = ["direct_search", "consultant", "comparison", "price_inquiry", "reliability_inquiry", "fuel_economy_inquiry"] as const;
  type ChatIntent = typeof CHAT_INTENTS[number];
  const CURRENT_YEAR = new Date().getFullYear();

  // Merge new (possibly partial/null) slots over the previously known ones. A field the
  // model omits or returns null must never erase a value the user already gave earlier.
  // Numeric fields are bound-checked so an implausible model output (e.g. minPrice: 0)
  // can't silently corrupt the conversation's memory.
  function mergeSlots(prev: ChatSlots, next: any): ChatSlots {
    const merged: ChatSlots = { ...prev };
    if (!next || typeof next !== "object") return merged;

    const setStr = (key: keyof ChatSlots) => {
      const v = next[key];
      if (typeof v === "string" && v.trim()) (merged as any)[key] = v.trim();
    };
    const setNum = (key: keyof ChatSlots, min: number, max: number) => {
      const v = Number(next[key]);
      if (!isNaN(v) && v >= min && v <= max) (merged as any)[key] = v;
    };

    setStr("make"); setStr("model"); setStr("generation"); setStr("city");
    setStr("bodyType"); setStr("condition"); setStr("fuelType"); setStr("transmission");
    setStr("countryOfOrigin");
    setNum("year", 1980, CURRENT_YEAR + 1);
    setNum("minPrice", 1, 500_000_000);
    setNum("maxPrice", 1, 500_000_000);
    setNum("seats", 2, 9);

    return merged;
  }

  // Explicit allowlist mapping (never a blind spread) - slot keys with no real DB
  // backing (generation/condition/seats) are intentionally NOT copied into the filter,
  // they stay in conversation memory only.
  function slotsToSearchParsed(slots: ChatSlots): SearchParsed {
    const parsed: SearchParsed = {};
    if (slots.make) parsed.make = slots.make;
    if (slots.model) parsed.model = slots.model;
    if (slots.city) parsed.city = slots.city;
    if (slots.minPrice !== undefined) parsed.minPrice = slots.minPrice;
    if (slots.maxPrice !== undefined) parsed.maxPrice = slots.maxPrice;
    if (slots.transmission) parsed.transmission = slots.transmission;
    if (slots.fuelType) parsed.fuel = slots.fuelType;
    if (slots.bodyType) parsed.bodyType = slots.bodyType;
    if (slots.year !== undefined) parsed.year = slots.year;
    if (slots.countryOfOrigin) parsed.countryOfOrigin = slots.countryOfOrigin;
    return parsed;
  }

  const carContextOf = (candidates: any[]) => candidates.map((c: any) => ({
    id: c.id, make: c.make, model: c.model, year: c.year, price: c.price,
    mileage: c.mileage, location: c.location, fuel_type: c.fuel_type,
    transmission: c.transmission, status: c.status,
  }));

  const UNDERSTAND_SCHEMA = {
    type: Type.OBJECT,
    properties: {
      intent: { type: Type.STRING, enum: CHAT_INTENTS as unknown as string[] },
      confidence: { type: Type.INTEGER },
      slots: {
        type: Type.OBJECT,
        properties: {
          make: { type: Type.STRING },
          model: { type: Type.STRING },
          generation: { type: Type.STRING },
          year: { type: Type.INTEGER },
          minPrice: { type: Type.NUMBER },
          maxPrice: { type: Type.NUMBER },
          city: { type: Type.STRING },
          bodyType: { type: Type.STRING },
          condition: { type: Type.STRING },
          fuelType: { type: Type.STRING },
          seats: { type: Type.INTEGER },
          transmission: { type: Type.STRING },
          countryOfOrigin: { type: Type.STRING },
        },
      },
      comparisonTargets: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: { make: { type: Type.STRING }, model: { type: Type.STRING } },
          required: ["make", "model"],
        },
      },
      followUpQuestion: { type: Type.STRING },
    },
    required: ["intent", "confidence", "slots"],
  };

  function buildUnderstandPrompt(message: string, history: { role: string; content: string }[], knownSlots: ChatSlots): string {
    const countryList = Object.entries(BRAND_COUNTRY_MAP).map(([make, country]) => `${make}=${country}`).join(", ");
    return `
انت محرك فهم نوايا لمساعد سيارات ذكي محترف. مهمتك تصنيف رسالة المستخدم إلى فئة واحدة بالظبط من 6، واستخراج كل المعلومات الممكنة، وتقييم مدى ثقتك.

الفئات الست:
- direct_search: طلب واضح ومحدد (ماركة/موديل/سنة/سعر واضحين).
- consultant: طلب غير مكتمل يحتاج أسئلة توضيحية (مثلاً "عايز عربية عيلة" من غير تفاصيل كافية).
- comparison: مقارنة بين سيارتين محددتين بالاسم.
- price_inquiry: سؤال عن سعر سيارة محددة.
- reliability_inquiry: سؤال عن موثوقية/أعطال سيارة محددة.
- fuel_economy_inquiry: سؤال عن استهلاك الوقود لسيارة محددة.

معلومات معروفة بالفعل من المحادثة (لا تسأل عنها تاني، واحتفظ بيها كاملة في ردك): ${JSON.stringify(knownSlots)}
آخر رسائل من المحادثة: ${JSON.stringify(history)}
رسالة المستخدم الجديدة: "${message}"
خريطة بلد المنشأ حسب الماركة (استخدمها لفهم عبارات زي "عربية ألمانية"): ${countryList}

التعليمات:
1. ادمج المعلومات الجديدة مع المعروفة بالفعل في حقل slots، ورجّع كل الحقول المعروفة مش بس الجديدة.
2. لو الفئة consultant والثقة أقل من 90: تصرف زي مستشار سيارات محترف حقيقي، مش استمارة أسئلة. اكتب سطر قصير برأيك الخبير بناءً على المعلومات المعروفة بالفعل (مثلاً لو الميزانية والماركة معروفين، علّق على مدى واقعية الخيارات بالميزانية دي)، ثم سطر فاضي، ثم سؤال واحد طبيعي فقط عن أهم معلومة ناقصة (الميزانية، جديدة أو مستعملة، سيدان أو SUV، السنة المفضلة، نوع الوقود، عدد المقاعد، المدينة). لا تسأل عن حاجة معروفة بالفعل. مثال على الأسلوب المطلوب: "بميزانية 300 ألف، الخيارات الألماني محدودة.\n\nتحب سيدان ولا SUV؟"
3. لو الفئة comparison: حدد السيارتين بالظبط في comparisonTargets.
4. الثقة (confidence) رقم من 0 إلى 100: كل ما المعلومات أوضح وأدق (ماركة وموديل معروفين بدقة) كل ما الثقة أعلى؛ عبارات عامة وغامضة تدّي ثقة واطية.
5. افهم الأخطاء الإملائية واللغة المختلطة (عربي/إنجليزي/عامية مصرية) بشكل طبيعي.
`;
  }

  const RESPOND_SCHEMA = {
    type: Type.OBJECT,
    properties: {
      text: { type: Type.STRING },
      matchedCarIds: { type: Type.ARRAY, items: { type: Type.INTEGER } },
    },
    required: ["text", "matchedCarIds"],
  };

  // Mode-specific instructions for the "respond" call - retrieval/grounding is already
  // done deterministically by searchCarsByFilters; this call only phrases the reply.
  function buildRespondPrompt(intent: ChatIntent, message: string, carContext: any[]): string {
    const base = `انت مساعد ذكي متخصص في السيارات لسوق سيارات مصري اسمه "أسواق السيارات". رد باللهجة المصرية أو العربية الفصحى البسيطة، بشكل ودود ومختصر واحترافي، زي خبير سيارات حقيقي.
السيارات المرشحة (مرشحة مسبقًا من قاعدة البيانات الفعلية، لا تخترع سيارات غير موجودة فيها): ${JSON.stringify(carContext)}
رسالة المستخدم: "${message}"`;

    const modeInstructions: Record<ChatIntent, string> = {
      direct_search: `التعليمات: اذكر فقط سيارات من القائمة أعلاه. لو القائمة فاضية قل ذلك بوضوح واقترح تعديل الطلب (ميزانية أو موديل مختلف).`,
      consultant: `التعليمات: اذكر فقط سيارات من القائمة أعلاه بناءً على تفضيلات المستخدم اللي جمعناها.`,
      comparison: `التعليمات: قارن بين السيارتين المطلوبتين بناءً على القائمة أعلاه فقط (السعر، الحالة، المواصفات المتاحة). لو مفيش سيارة متاحة فعليًا لأحد الطرفين، وضّح ذلك بدل ما تخترع.`,
      price_inquiry: `التعليمات: ركّز ردك على نطاق السعر الفعلي الموجود في القائمة أعلاه لهذه السيارة، من غير اختراع أرقام غير موجودة.`,
      reliability_inquiry: `التعليمات: قدّم رأي عام معروف عن موثوقية هذا الموديل بصفتك خبير سيارات (معرفة عامة عن السوق، مش بيانات مقاسة من قاعدة البيانات)، ثم اذكر لو فيه سيارات متاحة فعليًا من القائمة أعلاه.`,
      fuel_economy_inquiry: `التعليمات: قدّم رأي عام معروف عن استهلاك الوقود لهذا الموديل بصفتك خبير سيارات (معرفة عامة عن السوق، مش بيانات مقاسة من قاعدة البيانات)، ثم اذكر لو فيه سيارات متاحة فعليًا من القائمة أعلاه.`,
    };

    return `${base}\n${modeInstructions[intent]}\nرجّع الرد بصيغة JSON بحقلين فقط: "text" (ردك النصي) و"matchedCarIds" (مصفوفة IDs من القائمة المرشحة فقط).`;
  }

  async function respondWithCandidates(intent: ChatIntent, message: string, candidates: any[]): Promise<{ text: string; matchedCarIds: number[] } | null> {
    if (!genAI) return null;
    try {
      const response = await genAI.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: [{ role: "user", parts: [{ text: buildRespondPrompt(intent, message, carContextOf(candidates)) }] }],
        config: { responseMimeType: "application/json", responseSchema: RESPOND_SCHEMA },
      });
      const parsed = JSON.parse(response.text as string);
      if (typeof parsed.text !== "string") return null;
      return { text: parsed.text, matchedCarIds: Array.isArray(parsed.matchedCarIds) ? parsed.matchedCarIds : [] };
    } catch (e) {
      console.error("AI search respond-call error:", e);
      return null;
    }
  }

  app.post("/api/ai-search/chat", ...aiGuards, async (req: any, res: any) => {
    const message = aiMessage(req, res);
    if (message === null) return;
    // The message itself is not logged (it is user content); its length is enough to debug.
    console.log("[AI] search request, message length:", message.length, "| Gemini key exists:", !!genAI);

    const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const history = rawHistory
      .filter((h: any) => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
      .slice(-10)
      .map((h: any) => ({ role: h.role, content: String(h.content).slice(0, 500) }));

    const prevSlots: ChatSlots = (req.body?.slots && typeof req.body.slots === "object") ? req.body.slots : {};

    const allCars = getActiveCars();

    // Deterministic fallback path: used when no API key is configured, and on any
    // transient failure of the "understand" call below. Always echoes back slots so a
    // temporary failure never silently wipes the conversation's accumulated memory.
    const fallbackDirectSearch = () => {
      const outcome = searchCars(allCars, message);
      res.json({
        text: buildDeterministicReply(outcome),
        cars: outcome.cars.slice(0, 6),
        slots: prevSlots,
        intent: "direct_search",
        confidence: 100,
        done: true,
      });
    };

    if (!genAI) {
      console.log("[AI] no Gemini key configured - using deterministic fallback (no intent classification will run)");
      return fallbackDirectSearch();
    }

    try {
      const understandResponse = await genAI.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: [{ role: "user", parts: [{ text: buildUnderstandPrompt(message, history, prevSlots) }] }],
        config: { responseMimeType: "application/json", responseSchema: UNDERSTAND_SCHEMA },
      });

      const understood = JSON.parse(understandResponse.text as string);
      const intent: ChatIntent = (CHAT_INTENTS as readonly string[]).includes(understood?.intent) ? understood.intent : "direct_search";
      const rawConfidence = Number(understood?.confidence);
      const confidence = isNaN(rawConfidence) ? 0 : Math.max(0, Math.min(100, rawConfidence));
      const mergedSlots = mergeSlots(prevSlots, understood?.slots);
      console.log("[AI] Intent:", intent, "| Confidence:", confidence, "| Entities/slots:", JSON.stringify(mergedSlots));

      // Confidence gate is intent-agnostic: a low-confidence classification into ANY
      // bucket falls back to a clarifying question instead of searching on a thin or
      // wrong slot set - guards against the model misclassifying an ambiguous message
      // into a non-consultant bucket at low confidence.
      if (confidence < 90) {
        const followUp = typeof understood?.followUpQuestion === "string" && understood.followUpQuestion.trim()
          ? understood.followUpQuestion.trim()
          : "تحب سيارة جديدة ولا مستعملة، وميزانيتك قد ايه تقريبًا؟";
        return res.json({ text: followUp, cars: [], slots: mergedSlots, intent: "consultant", confidence, done: false });
      }

      let candidates: any[];
      const comparisonTargets = Array.isArray(understood?.comparisonTargets) ? understood.comparisonTargets : [];
      if (intent === "comparison" && comparisonTargets.length >= 2) {
        const targets = comparisonTargets.slice(0, 2);
        const sideResults = targets.map((t: any) => {
          const parsed: SearchParsed = {};
          if (typeof t?.make === "string" && t.make) parsed.make = t.make;
          if (typeof t?.model === "string" && t.model) parsed.model = t.model;
          return searchCarsByFilters(allCars, parsed, {}).cars.slice(0, 5);
        });
        candidates = [
          ...sideResults[0].map((c: any) => ({ ...c, comparisonGroup: "a" })),
          ...sideResults[1].map((c: any) => ({ ...c, comparisonGroup: "b" })),
        ];
      } else {
        const parsed = slotsToSearchParsed(mergedSlots);
        const outcome = searchCarsByFilters(allCars, parsed, {
          fuelEconomyIntent: intent === "fuel_economy_inquiry",
          reliabilityIntent: intent === "reliability_inquiry",
        });
        candidates = outcome.cars.slice(0, 15);
      }

      const respondResult = await respondWithCandidates(intent, message, candidates);
      if (!respondResult) {
        return res.json({
          text: "لقيت لك بعض السيارات اللي ممكن تناسبك:",
          cars: candidates.slice(0, 6),
          slots: mergedSlots,
          intent,
          confidence,
          done: true,
        });
      }

      const candidateIds = new Set(candidates.map((c: any) => c.id));
      const matchedCars = candidates.filter((c: any) => respondResult.matchedCarIds.includes(c.id) && candidateIds.has(c.id));

      res.json({
        text: respondResult.text,
        cars: matchedCars.length > 0 ? matchedCars : candidates.slice(0, 6),
        slots: mergedSlots,
        intent,
        confidence,
        done: true,
      });
    } catch (e) {
      console.error("AI search chat error, falling back to deterministic search:", e);
      fallbackDirectSearch();
    }
  });

  // ---------- Unified smart search: silent car-vs-parts domain detection ----------
  // New endpoint, defined here (never inside the block above) so it can reuse the
  // existing car pipeline's prompts/schemas/search by reference. UNDERSTAND_SCHEMA,
  // RESPOND_SCHEMA, buildUnderstandPrompt, buildRespondPrompt, and the
  // /api/ai-search/chat handler above are never modified by this addition.

  const getActivePartsForSearch = (): any[] => {
    const parts = db.prepare(`
      SELECT parts.*, dealers.name as dealer_name, dealers.location as dealer_location
      FROM parts JOIN dealers ON dealers.id = parts.dealer_id
      WHERE parts.status = 'available' AND dealers.status = 'active'
    `).all() as any[];
    const getCompat = db.prepare("SELECT make, model, year_from, year_to FROM part_compatibility WHERE part_id = ?");
    return parts.map((p) => {
      let images: string[] = [];
      try { images = p.images ? JSON.parse(p.images) : []; } catch { images = []; }
      return { ...p, images, delivery_supported: !!p.delivery_supported, compatibility: getCompat.all(p.id) };
    });
  };

  if (PARTS_MARKETPLACE_ENABLED) {
    app.post("/api/smart-search/chat", ...aiGuards, async (req: any, res: any) => {
      const message = aiMessage(req, res);
      if (message === null) return;

      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
      const history = rawHistory
        .filter((h: any) => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
        .slice(-10)
        .map((h: any) => ({ role: h.role, content: String(h.content).slice(0, 500) }));

      const prevSlots: ChatSlots = (req.body?.slots && typeof req.body.slots === "object") ? req.body.slots : {};

      const classification = await classifyDomain(genAI, message, history);
      const CAR_DOMAIN_THRESHOLD = 60;

      // Ambiguous, or low-confidence either way: never ask "car or parts?" - just
      // search both deterministically and return whichever arrays have results.
      const runAmbiguous = () => {
        const carOutcome = searchCars(getActiveCars(), message);
        const partOutcome = searchParts(getActivePartsForSearch(), message);
        const cars = carOutcome.cars.slice(0, 6);
        const parts = partOutcome.parts.slice(0, 6);
        let text: string;
        if (cars.length === 0 && parts.length === 0) {
          text = "مش لاقي نتائج مطابقة. جرب توضح الماركة/الموديل لو بتدور على سيارة، أو اسم القطعة والموديل المتوافق لو بتدور على قطعة غيار.";
        } else if (cars.length > 0 && parts.length > 0) {
          text = `لقيت لك ${cars.length} سيارة و${parts.length} قطعة غيار ممكن تناسب طلبك:`;
        } else if (cars.length > 0) {
          text = buildDeterministicReply(carOutcome);
        } else {
          text = buildDeterministicPartsReply(partOutcome);
        }
        res.json({ text, cars, parts, slots: prevSlots, domain: "ambiguous", confidence: classification.confidence, done: true });
      };

      if (classification.domain === "ambiguous" || classification.confidence < CAR_DOMAIN_THRESHOLD || !genAI) {
        return runAmbiguous();
      }

      try {
        if (classification.domain === "car") {
          // Same understand -> search -> respond pipeline as /api/ai-search/chat,
          // calling the exact same functions by reference (never re-implemented).
          const understandResponse = await genAI.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: [{ role: "user", parts: [{ text: buildUnderstandPrompt(classification.carQuery || message, history, prevSlots) }] }],
            config: { responseMimeType: "application/json", responseSchema: UNDERSTAND_SCHEMA },
          });
          const understood = JSON.parse(understandResponse.text as string);
          const intent: ChatIntent = (CHAT_INTENTS as readonly string[]).includes(understood?.intent) ? understood.intent : "direct_search";
          const rawConfidence = Number(understood?.confidence);
          const confidence = isNaN(rawConfidence) ? 0 : Math.max(0, Math.min(100, rawConfidence));
          const mergedSlots = mergeSlots(prevSlots, understood?.slots);

          if (confidence < 90) {
            const followUp = typeof understood?.followUpQuestion === "string" && understood.followUpQuestion.trim()
              ? understood.followUpQuestion.trim()
              : "تحب سيارة جديدة ولا مستعملة، وميزانيتك قد ايه تقريبًا؟";
            return res.json({ text: followUp, cars: [], parts: [], slots: mergedSlots, domain: "car", intent: "consultant", confidence, done: false });
          }

          const parsed = slotsToSearchParsed(mergedSlots);
          const outcome = searchCarsByFilters(getActiveCars(), parsed, {
            fuelEconomyIntent: intent === "fuel_economy_inquiry",
            reliabilityIntent: intent === "reliability_inquiry",
          });
          const candidates = outcome.cars.slice(0, 15);
          const respondResult = await respondWithCandidates(intent, message, candidates);
          const cars = respondResult
            ? (candidates.filter((c: any) => respondResult.matchedCarIds.includes(c.id)).length > 0
                ? candidates.filter((c: any) => respondResult.matchedCarIds.includes(c.id))
                : candidates.slice(0, 6))
            : candidates.slice(0, 6);

          return res.json({
            text: respondResult?.text || "لقيت لك بعض السيارات اللي ممكن تناسبك:",
            cars, parts: [], slots: mergedSlots, domain: "car", intent, confidence, done: true,
          });
        }

        // domain === "parts"
        const partParsed = parsePartQuery(classification.partsQuery || message);
        const partOutcome = searchPartsByFilters(getActivePartsForSearch(), partParsed);
        const partCandidates = partOutcome.parts.slice(0, 15);
        const partsRespond = await respondWithPartsCandidates(genAI, message, partCandidates);
        const parts = partsRespond
          ? (partCandidates.filter((p: any) => partsRespond.matchedPartIds.includes(p.id)).length > 0
              ? partCandidates.filter((p: any) => partsRespond.matchedPartIds.includes(p.id))
              : partCandidates.slice(0, 6))
          : partCandidates.slice(0, 6);

        res.json({
          text: partsRespond?.text || buildDeterministicPartsReply(partOutcome),
          cars: [], parts, slots: prevSlots, domain: "parts", confidence: classification.confidence, done: true,
        });
      } catch (e) {
        console.error("[SmartSearch] chat error, falling back to ambiguous dual search:", e);
        runAmbiguous();
      }
    });
  }

  app.get("/api/dealers", (req, res) => {
    const { type } = req.query;
    
    if (type === "top") {
      // Ranking logic:
      // Score = (branches_count * 3) + (number_of_cars * 1) + (average_rating * 5) + (price_transparency_bonus)
      // Price transparency bonus: +10 if all cars have price > 0
      // Listings and followers are counted once for all dealers (see getActiveCars).
      const dealers = db.prepare(`
        WITH listed AS (
          SELECT dealer_id, COUNT(*) AS total, SUM(price IS NULL OR price = 0) AS unpriced FROM cars GROUP BY dealer_id
        ), followed AS (
          SELECT dealer_id, COUNT(*) AS total FROM dealer_follows GROUP BY dealer_id
        )
        SELECT
          d.*,
          COALESCE(listed.total, 0) as car_count,
          COALESCE(followed.total, 0) as followers_count,
          (SELECT AVG(rating_value) FROM dealer_ratings WHERE dealer_id = d.id) as avg_rating,
          (SELECT COUNT(*) FROM dealer_ratings WHERE dealer_id = d.id) as reviews_count,
          (
            (d.branches_count * 3) +
            COALESCE(listed.total, 0) +
            (COALESCE((SELECT AVG(rating_value) FROM dealer_ratings WHERE dealer_id = d.id), 0) * 5) +
            (CASE WHEN COALESCE(listed.unpriced, 0) = 0 AND COALESCE(listed.total, 0) > 0 THEN 10 ELSE 0 END)
          ) as score
        FROM dealers d
        LEFT JOIN listed ON listed.dealer_id = d.id
        LEFT JOIN followed ON followed.dealer_id = d.id
        WHERE d.status = 'active'
        ORDER BY score DESC
        LIMIT 6
      `).all();
      
      return res.json(dealers.map((d: any) => ({
        ...presentDealer(d),
        rating: d.avg_rating || d.rating || 0, // Fallback to legacy rating if no new ratings
        reviews_count: d.reviews_count || 0
      })));
    }

    let query = `
      SELECT dealers.*, COALESCE(listed.total, 0) as car_count, COALESCE(followed.total, 0) as followers_count
      FROM dealers
      LEFT JOIN (SELECT dealer_id, COUNT(*) AS total FROM cars GROUP BY dealer_id) AS listed ON listed.dealer_id = dealers.id
      LEFT JOIN (SELECT dealer_id, COUNT(*) AS total FROM dealer_follows GROUP BY dealer_id) AS followed ON followed.dealer_id = dealers.id
      WHERE dealers.status = 'active'`;
    const params: any[] = [];

    if (type === "luxury") {
      query += " AND dealers.is_luxury = 1";
    }

    const dealers = db.prepare(query).all(...params);
    res.json(dealers.map((d: any) => ({
      ...presentDealer(d),
      rating: db.prepare("SELECT AVG(rating_value) as avg FROM dealer_ratings WHERE dealer_id = ?").get(d.id)?.avg || d.rating || 0,
      reviews_count: db.prepare("SELECT COUNT(*) as count FROM dealer_ratings WHERE dealer_id = ?").get(d.id)?.count || 0
    })));
  });

  app.get("/api/dealers/:id", (req, res) => {
    const dealer = db.prepare(`
      SELECT 
        d.*,
        (SELECT AVG(rating_value) FROM dealer_ratings WHERE dealer_id = d.id) as avg_rating,
        (SELECT COUNT(*) FROM dealer_ratings WHERE dealer_id = d.id) as reviews_count_new,
        (SELECT COUNT(*) FROM dealer_follows WHERE dealer_id = d.id) as followers_count
      FROM dealers d 
      WHERE d.id = ?
    `).get(req.params.id) as any;
    
    const cars = db.prepare("SELECT * FROM cars WHERE dealer_id = ? AND status != 'hidden'").all(req.params.id);
    const branches = db.prepare("SELECT * FROM dealer_branches WHERE dealer_id = ?").all(req.params.id);
    if (!dealer || dealer.status !== 'active') return res.status(404).json({ error: "Dealer not found" });
    
    res.json({ 
      ...presentDealer(dealer), 
      rating: dealer.avg_rating || dealer.rating || 0,
      reviews_count: dealer.reviews_count_new || 0,
      cars: cars.map(presentCar),
      branches: branches
    });
  });

  app.post("/api/dealers/:id/rate", authenticate, (req: any, res) => {
    const { rating } = req.body;
    const dealerId = req.params.id;
    const userId = req.user.id;

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ error: "Invalid rating value" });
    }

    // Only an existing, public showroom can be rated; dealers cannot rate themselves.
    const dealer = db.prepare("SELECT user_id, status FROM dealers WHERE id = ?").get(dealerId) as any;
    if (!dealer || dealer.status !== 'active') {
      return res.status(404).json({ error: "Dealer not found" });
    }
    if (dealer.user_id === userId) {
      return res.status(403).json({ error: "Dealers cannot rate themselves" });
    }

    try {
      db.prepare(`
        INSERT INTO dealer_ratings (dealer_id, user_id, rating_value)
        VALUES (?, ?, ?)
        ON CONFLICT(dealer_id, user_id) DO UPDATE SET rating_value = excluded.rating_value
      `).run(dealerId, userId, rating);
      
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: "Failed to submit rating" });
    }
  });

  app.get("/api/dealer/profile", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can access this" });
    const dealer = db.prepare("SELECT * FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (dealer) {
      const branches = db.prepare("SELECT * FROM dealer_branches WHERE dealer_id = ?").all(dealer.id);
      dealer.branches = branches;
    }
    res.json(dealer);
  });

  app.put("/api/dealer/profile", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can access this" });
    const { name, logo, description, location, phone, whatsapp_number, address, map_location_link, branches } = req.body;

    // A showroom always has a name: a request without one must not erase it.
    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ error: "Showroom name is required" });
    }

    if (!isValidEgyptE164(phone)) {
      return res.status(400).json({ error: "Invalid phone number format" });
    }
    if (whatsapp_number && !isValidEgyptE164(whatsapp_number)) {
      return res.status(400).json({ error: "Invalid WhatsApp number format" });
    }
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        if (branch.phone && !isValidEgyptE164(branch.phone)) {
          return res.status(400).json({ error: "Invalid branch phone number format" });
        }
      }
    }

    const dealer = db.prepare("SELECT id, logo FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer not found" });

    // A new logo sent inline (website) is stored as a file; other values must be
    // this server's upload or the default avatar.
    let resolvedLogo: { logo: string | null; created: string[] };
    try {
      resolvedLogo = resolveLogo(db, config.uploadsDir, mediaLimits, dealer.id, logo, dealer.logo);
    } catch (e) {
      if (e instanceof MediaError) return res.status(e.status).json({ error: e.message });
      throw e;
    }

    try {
      // Profile and branches change together or not at all.
      db.transaction(() => {
        db.prepare(`
          UPDATE dealers
          SET name = ?, logo = ?, description = ?, location = ?, phone = ?, whatsapp_number = ?, address = ?, map_location_link = ?
          WHERE user_id = ?
        `).run(name.trim(), resolvedLogo.logo, description, location, phone, whatsapp_number, address, map_location_link, req.user.id);

        if (Array.isArray(branches)) {
          // Cars and staff assigned to a replaced branch become unassigned.
          db.prepare("UPDATE cars SET branch_id = NULL WHERE branch_id IN (SELECT id FROM dealer_branches WHERE dealer_id = ?)").run(dealer.id);
          db.prepare("UPDATE dealer_employees SET branch_id = NULL WHERE branch_id IN (SELECT id FROM dealer_branches WHERE dealer_id = ?)").run(dealer.id);
          db.prepare("UPDATE service_centers SET branch_id = NULL WHERE branch_id IN (SELECT id FROM dealer_branches WHERE dealer_id = ?)").run(dealer.id);
          db.prepare("DELETE FROM dealer_branches WHERE dealer_id = ?").run(dealer.id);
          const insertBranch = db.prepare("INSERT INTO dealer_branches (dealer_id, name, address, map_link, phone) VALUES (?, ?, ?, ?, ?)");
          for (const branch of branches) {
            insertBranch.run(dealer.id, branch?.name, branch?.address, branch?.map_link || null, branch?.phone || null);
          }
        }
      })();
    } catch (e) {
      discardCreated(db, config.uploadsDir, resolvedLogo.created);
      throw e;
    }
    if (dealer.logo !== resolvedLogo.logo) releaseFiles(db, config.uploadsDir, [dealer.logo]);

    res.json({ success: true });
  });

  // Favorites
  app.get("/api/favorites", authenticate, (req: any, res) => {
    const favorites = db.prepare(`
      SELECT cars.*, dealers.name as dealer_name
      FROM favorites
      JOIN cars ON favorites.car_id = cars.id
      JOIN dealers ON cars.dealer_id = dealers.id
      WHERE favorites.user_id = ? AND cars.status != 'hidden' AND dealers.status = 'active'
    `).all(req.user.id);
    res.json(favorites.map(presentCar));
  });

  app.post("/api/favorites/:carId", authenticate, (req: any, res) => {
    try {
      db.prepare("INSERT INTO favorites (user_id, car_id) VALUES (?, ?)").run(req.user.id, req.params.carId);
      
      // Notify dealer
      const car = db.prepare("SELECT dealer_id, make, model FROM cars WHERE id = ?").get(req.params.carId) as any;
      if (car) {
        const dealer = db.prepare("SELECT user_id FROM dealers WHERE id = ?").get(car.dealer_id) as any;
        if (dealer && dealer.user_id !== req.user.id) {
          createNotification(dealer.user_id, "favorite", `قام مستخدم بإضافة سيارتك (${car.make} ${car.model}) إلى المفضلة`);
        }
      }
      
      res.json({ success: true });
    } catch (e) {
      db.prepare("DELETE FROM favorites WHERE user_id = ? AND car_id = ?").run(req.user.id, req.params.carId);
      res.json({ success: true, removed: true });
    }
  });

  // Auth Routes
  // Allowed values for the optional dealer-category picker (only shown in the UI
  // behind DEALER_CATEGORIES_ENABLED/PARTS_MARKETPLACE_ENABLED). Omitting either field
  // falls back to the dealers table's own column defaults ('car_dealer'/'single'),
  // which is byte-identical to registration behavior before this addition.
  const VALID_BUSINESS_TYPES = ["car_dealer", "parts_dealer"];
  const VALID_DEALER_CATEGORIES = ["single", "multi_branch", "chain", "importer", "official_agent"];

  app.post("/api/auth/register", authLimiter, async (req, res) => {
    let { email, password, name, role, phone, whatsapp_number, branches_count, address, latitude, longitude, logo, captchaToken, business_type, dealer_category } = req.body;
    email = normalizeEmail(email);

    // Input Validation
    if (!email || typeof password !== "string" || !password || typeof name !== "string" || !name) {
      return res.status(400).json({ error: "All required fields must be filled" });
    }
    // Only buyers and dealers can sign up; admin accounts are never self-service.
    if (role !== undefined && role !== "user" && role !== "dealer") {
      return res.status(400).json({ error: "Invalid role" });
    }
    if (!validator.isEmail(email)) {
      return res.status(400).json({ error: "Invalid email format" });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }
    if (role === 'dealer' && (!isValidEgyptE164(phone) || !isValidEgyptE164(whatsapp_number))) {
      return res.status(400).json({ error: "Phone and WhatsApp numbers must be a valid Egyptian mobile number (e.g. +201012345678)" });
    }
    if (business_type !== undefined && !VALID_BUSINESS_TYPES.includes(business_type)) {
      return res.status(400).json({ error: "Invalid business type" });
    }
    if (dealer_category !== undefined && !VALID_DEALER_CATEGORIES.includes(dealer_category)) {
      return res.status(400).json({ error: "Invalid dealer category" });
    }
    // Google Play's user-generated content policy: accounts (buyers and dealers)
    // must accept the Terms of Use and Privacy Policy before they can post.
    // Only the JSON boolean true counts; "true", 1 or a missing field do not.
    if (req.body?.accept_terms !== true) {
      return res.status(400).json({ error: "You must accept the Terms of Use and Privacy Policy to create an account" });
    }

    // reCAPTCHA verification
    if (process.env.RECAPTCHA_SECRET && !(await verifyRecaptcha(captchaToken))) {
      return res.status(400).json({ error: "reCAPTCHA verification failed" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    // Stored as typed: React and Flutter escape text when they show it, so escaping
    // it here as well showed "&amp;" and "&#x2F;" in showroom names and addresses.
    const plainName = String(name).trim();

    try {
      // A pending (unverified) registration for this email is not a conflict — refresh
      // its details and resend the OTP instead of blocking the user with a dead-end error.
      const existingUser = db.prepare("SELECT id, is_verified FROM users WHERE email = ?").get(email) as any;
      if (existingUser && existingUser.is_verified) {
        return res.status(400).json({ error: "Email already exists" });
      }

      let userId: number;
      if (existingUser) {
        userId = existingUser.id;
        db.prepare("UPDATE users SET password = ?, name = ?, role = ?, terms_accepted_at = CURRENT_TIMESTAMP, terms_version = ? WHERE id = ?").run(
          hashedPassword,
          plainName,
          role || 'user',
          LEGAL_TERMS_VERSION,
          userId
        );
      } else {
        const result = db.prepare(
          "INSERT INTO users (email, password, name, role, is_verified, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP, ?)"
        ).run(
          email,
          hashedPassword,
          plainName,
          role || 'user',
          LEGAL_TERMS_VERSION
        );
        userId = result.lastInsertRowid as number;
      }

      if (role === 'dealer') {
        // Falls back to the same values as the dealers table's own column defaults
        // when omitted, so a request that never sends these fields (e.g. before the
        // registration UI added the picker) behaves exactly as it did before.
        const resolvedBusinessType = business_type || 'car_dealer';
        const resolvedDealerCategory = dealer_category || 'single';

        // The default avatar first; an uploaded logo replaces it below once the dealer row exists.
        const defaultLogo = `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(plainName)}`;
        const existingDealer = db.prepare("SELECT id, logo FROM dealers WHERE user_id = ?").get(userId) as any;
        if (existingDealer) {
          db.prepare(`
            UPDATE dealers SET name = ?, logo = ?, phone = ?, whatsapp_number = ?, branches_count = ?, address = ?, latitude = ?, longitude = ?, business_type = ?, dealer_category = ?
            WHERE id = ?
          `).run(
            plainName,
            defaultLogo,
            phone || '',
            whatsapp_number || '',
            branches_count || 1,
            String(address || '').trim(),
            latitude || null,
            longitude || null,
            resolvedBusinessType,
            resolvedDealerCategory,
            existingDealer.id
          );
        } else {
          db.prepare(`
            INSERT INTO dealers (user_id, name, logo, phone, whatsapp_number, branches_count, address, latitude, longitude, rating, business_type, dealer_category)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            userId,
            plainName,
            defaultLogo,
            phone || '',
            whatsapp_number || '',
            branches_count || 1,
            String(address || '').trim(),
            latitude || null,
            longitude || null,
            5.0,
            resolvedBusinessType,
            resolvedDealerCategory
          );
        }
        if (existingDealer) releaseFiles(db, config.uploadsDir, [existingDealer.logo]);
        if (logo) {
          const dealerRow = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(userId) as any;
          try {
            const stored = resolveLogo(db, config.uploadsDir, mediaLimits, dealerRow.id, logo, null);
            db.prepare("UPDATE dealers SET logo = ? WHERE id = ?").run(stored.logo || defaultLogo, dealerRow.id);
          } catch (e) {
            // An unusable logo never blocks registration: the default avatar stays.
            if (!(e instanceof MediaError)) throw e;
          }
        }
      }

      const otpResult = await sendOtp(email, "register", req.ip, plainName);
      if (!otpResult.success) {
        return res.status(429).json({ error: otpResult.error });
      }

      res.json({
        success: true,
        email,
        requiresOtpVerification: true
      });
    } catch (e) {
      console.error("Registration error:", e);
      res.status(400).json({ error: "Email already exists" });
    }
  });

  // Send/resend an OTP for registration, forgot-password, or change-email.
  // Resend uses the exact same underlying logic — there is only one send path.
  const handleSendOtp = async (req: any, res: any) => {
    let { email, purpose } = req.body;
    email = normalizeEmail(email);
    // "change_email" has no flow that uses its code, so it sends nothing any more.
    const allowedPurposes = ["register", "forgot_password"];

    if (!email || !validator.isEmail(email)) {
      return res.status(400).json({ error: "Valid email is required" });
    }
    if (!allowedPurposes.includes(purpose)) {
      return res.status(400).json({ error: "Invalid purpose" });
    }

    const user = db.prepare("SELECT id, name, role, is_verified FROM users WHERE email = ?").get(email) as any;

    // Unknown addresses and administrators get the same answer and no email
    // (see selfServiceResetAllowed).
    if (purpose === "forgot_password" && !selfServiceResetAllowed(user)) {
      return res.json({ success: true }); // Don't reveal if the account exists
    }
    if (purpose === "register" && user?.is_verified) {
      return res.status(400).json({ error: "Email already verified" });
    }
    // A sign-up code goes only to an address with a pending registration:
    // this endpoint cannot be used to send email to arbitrary addresses.
    if (purpose === "register" && !user) {
      return res.json({ success: true });
    }

    const result = await sendOtp(email, purpose, req.ip, user?.name);
    if (!result.success) {
      return res.status(429).json(result);
    }
    res.json({ success: true });
  };

  app.post("/api/auth/send-otp", authLimiter, handleSendOtp);
  app.post("/api/auth/resend-otp", authLimiter, handleSendOtp);

  app.post("/api/auth/verify-otp", authLimiter, async (req: any, res) => {
    let { email, otp, purpose } = req.body;
    email = normalizeEmail(email);

    if (!email || !otp || !purpose) {
      return res.status(400).json({ error: "Email, code, and purpose are required" });
    }

    const result = await verifyOtp(email, purpose, String(otp));
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }

    if (purpose === "register") {
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as any;
      if (!user) {
        return res.status(404).json({ error: "Account not found" });
      }
      // Verifying an email must never lift a ban.
      const blockedReason = accountBlockReason(db, user);
      if (blockedReason) {
        return res.status(403).json({ error: blockedReason });
      }
      db.prepare("UPDATE users SET is_verified = 1 WHERE id = ?").run(user.id);

      let dealerId = null;
      if (user.role === 'dealer') {
        const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(user.id) as any;
        dealerId = dealer?.id;
      }

      logActivity("Email verified", user.id, `User ${user.id} verified their email via OTP`);
      const token = signToken(user, dealerId);
      return res.json({
        success: true,
        token,
        user: { id: user.id, email: user.email, name: user.name, role: user.role, dealerId }
      });
    }

    res.json({ success: true });
  });

  app.post("/api/auth/forgot-password", authLimiter, async (req, res) => {
    let { email } = req.body;
    email = normalizeEmail(email);
    if (!email) {
      return res.status(400).json({ error: "Valid email is required" });
    }
    const user = db.prepare("SELECT id, name, role FROM users WHERE email = ?").get(email) as any;

    if (!selfServiceResetAllowed(user)) {
      return res.json({ success: true }); // Don't reveal if user exists
    }

    const result = await sendOtp(email, "forgot_password", req.ip, user.name);
    if (!result.success) {
      return res.status(429).json(result);
    }

    res.json({ success: true });
  });

  app.post("/api/auth/reset-password", authLimiter, async (req, res) => {
    let { email, otp, password } = req.body;
    email = normalizeEmail(email);

    if (!email || !otp || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Email, code, and new password are required" });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    // Checked before the code: an administrator's password is never reset
    // here, even with a code issued before this rule existed. The answer is
    // the one an address without a pending code gets.
    const owner = db.prepare("SELECT id, role FROM users WHERE email = ?").get(email) as any;
    if (owner && !selfServiceResetAllowed(owner)) {
      return res.status(400).json({ error: "No verification code found. Please request a new one." });
    }

    const result = await verifyOtp(email, "forgot_password", String(otp));
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }

    const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as any;
    if (!user) {
      return res.status(404).json({ error: "Account not found" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashedPassword, user.id);
    // A password reset signs the account out everywhere.
    bumpTokenVersion(db, user.id);

    res.json({ success: true });
  });

  app.post("/api/auth/login", authLimiter, async (req, res) => {
    let { email, password, captchaToken } = req.body;
    email = normalizeEmail(email);

    // Input Validation
    if (!email || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    // reCAPTCHA verification
    if (process.env.RECAPTCHA_SECRET && !(await verifyRecaptcha(captchaToken))) {
      return res.status(400).json({ error: "reCAPTCHA verification failed" });
    }

    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as any;
    if (!user || !(await bcrypt.compare(password, user.password))) {
      if (user) logActivity("Failed login attempt", user.id, "Wrong password");
      return res.status(401).json({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة" });
    }

    const blockedReason = accountBlockReason(db, user);
    if (blockedReason) {
      logActivity("Blocked login attempt", user.id, `Suspended account tried to log in: ${user.id}`);
      return res.status(403).json({ error: blockedReason, accountBlocked: true });
    }

    if (!user.is_verified) {
      logActivity("Failed login attempt", user.id, `Unverified login attempt: ${email}`);
      return res.status(403).json({
        error: "Please verify your email first.",
        requiresOtpVerification: true,
        email: user.email
      });
    }

    let dealerId = null;
    if (user.role === 'dealer') {
      const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(user.id) as any;
      dealerId = dealer?.id;
    }

    logActivity("Successful login", user.id, `User ${user.id} logged in`);
    const token = signToken(user, dealerId);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role, dealerId } });
  });

  // Notifications API
  app.get("/api/notifications", authenticate, (req: any, res) => {
    const notifications = db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC").all(req.user.id);
    res.json(notifications);
  });

  app.put("/api/notifications/:id/read", authenticate, (req: any, res) => {
    db.prepare("UPDATE notifications SET is_read = 1 WHERE notification_id = ? AND user_id = ?").run(req.params.id, req.user.id);
    res.json({ success: true });
  });

  // Privacy & Security API
  app.post("/api/auth/change-password", authenticate, async (req: any, res) => {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || newPassword.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }
    const user = db.prepare("SELECT password FROM users WHERE id = ?").get(req.user.id) as any;

    if (!user || !(await bcrypt.compare(currentPassword, user.password))) {
      return res.status(400).json({ error: "كلمة المرور الحالية غير صحيحة" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashedPassword, req.user.id);
    // Every other session ends (as after a reset or logout-all); this device
    // continues with the fresh token returned here.
    bumpTokenVersion(db, req.user.id);
    const fresh = db.prepare("SELECT id, email, name, role, COALESCE(token_version, 0) as token_version FROM users WHERE id = ?").get(req.user.id) as any;
    const dealerRow = fresh.role === 'dealer' ? (db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any) : null;

    logActivity("Password changed", req.user.id, "User changed their password");
    res.json({ success: true, token: signToken(fresh, dealerRow?.id ?? null) });
  });

  app.post("/api/auth/logout-all", authenticate, (req: any, res) => {
    // Ends every session, including this one: all tokens issued so far stop working.
    bumpTokenVersion(db, req.user.id);
    logActivity("Logout from all devices", req.user.id, "User requested logout from all devices");
    res.json({ success: true });
  });

  // Self-service account deletion (required by the app stores and promised in
  // the privacy policy). Personal data is erased and the account is closed for
  // good; rows other records point at are anonymised rather than removed so
  // nothing else breaks. A dealer's showroom and listings leave the public site.
  app.post("/api/auth/delete-account", authenticate, async (req: any, res) => {
    const { password } = req.body || {};
    if (typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Password is required to delete the account" });
    }
    const user = db.prepare("SELECT id, role, password FROM users WHERE id = ?").get(req.user.id) as any;
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(400).json({ error: "كلمة المرور غير صحيحة" });
    }
    if (user.role === 'super_admin') {
      return res.status(400).json({ error: "Administrator accounts cannot be deleted here" });
    }

    // What is removed and what is kept: services/accountDeletion.ts.
    closeAccount(user.id);
    res.json({ success: true });
  });

  // Account deletion from the website (required by Google Play for people who
  // no longer have the app). The requester proves ownership with the account's
  // email and password; a wrong password and an unknown email get the same
  // answer, so the form never reveals whether an address is registered.
  const DELETE_REQUEST_DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);
  app.post("/api/account/delete-request", authLimiter, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const notVerified = { error: "We could not verify these details. Check the email and password, or reset your password first." };
    if (!email || typeof password !== "string" || !password) return res.status(400).json(notVerified);
    const user = db.prepare("SELECT id, role, password FROM users WHERE email = ?").get(email) as any;
    // An unknown email still costs one bcrypt comparison, so response time
    // does not reveal whether the address is registered.
    const matches = await bcrypt.compare(password, user?.password || DELETE_REQUEST_DUMMY_HASH);
    if (!user || !matches) return res.status(400).json(notVerified);
    if (user.role === 'super_admin') {
      return res.status(400).json({ error: "Administrator accounts cannot be deleted here" });
    }
    closeAccount(user.id);
    logActivity("Account deleted from the website", user.id, "");
    res.json({ success: true });
  });

  // Swaps a still-valid session token for a fresh one (same session: a
  // revoked, banned or expired token is refused by authenticate).
  app.post("/api/auth/refresh", authenticate, (req: any, res) => {
    const user = db.prepare("SELECT id, email, name, role, COALESCE(token_version, 0) as token_version FROM users WHERE id = ?").get(req.user.id) as any;
    const dealerRow = user.role === 'dealer' ? (db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(user.id) as any) : null;
    res.json({ token: signToken(user, dealerRow?.id ?? null), user: { id: user.id, email: user.email, name: user.name, role: user.role, dealerId: dealerRow?.id ?? null } });
  });

  app.get("/api/auth/me", authenticate, (req: any, res) => {
    const user = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(req.user.id) as any;
    const dealer = db.prepare("SELECT phone FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    res.json({ ...user, phone: dealer?.phone || "" });
  });

  // Car Management
  // Photos for listings, parts and logos (the app uploads all of them here).
  app.post(
    "/api/cars/upload",
    authenticate,
    mediaGate,
    receiveFiles(uploadCarImages.array("images", 10), (head, f) => sniffImage(head) === f.mimetype, "Only .jpg, .png and .webp images are allowed"),
    (req: any, res) => {
      const files = (req.files as any[]) || [];
      if (files.length === 0) {
        return res.status(400).json({ error: "At least 1 image is required" });
      }
      const imageUrls = files.map((file) => `/uploads/cars/${file.filename}`);
      files.forEach((file, i) => recordFile(db, imageUrls[i], req.mediaDealerId, file.size));
      res.json({ images: imageUrls });
    }
  );

  app.post("/api/cars", authenticate, cooldownMiddleware("add_car", 10), (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can add cars" });
    
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id) as any;
    if (!canPostCar(user)) {
      return res.status(403).json({ error: "Monthly car posting limit reached for your plan" });
    }

    const dealer = db.prepare("SELECT id, status, business_type FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });
    if (dealer.status !== 'active') return res.status(403).json({ error: "Your account is pending approval" });
    if ((dealer.business_type || 'car_dealer') !== 'car_dealer') {
      return res.status(403).json({ error: "This feature is not available for your dealer type" });
    }

    const { video_url } = req.body || {};
    if (video_url && !ownUploadedReel(video_url, dealer.id)) {
      return res.status(400).json({ error: "Invalid video" });
    }
    // Dealers choose between the public states; 'hidden' is an admin moderation
    // state, and any other value falls back to "available" (unchanged contract).
    const status = (CAR_STATUSES as readonly unknown[]).includes(req.body?.status) ? req.body.status : "available";

    let fields;
    try {
      fields = validateCarFields(req.body);
    } catch (e) {
      if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
      throw e;
    }
    let resolved: { images: string[]; created: string[] };
    try {
      resolved = resolveImages(db, config.uploadsDir, mediaLimits, dealer.id, req.body.images, { folder: "cars" });
    } catch (e) {
      if (e instanceof MediaError) return res.status(e.status).json({ error: e.message });
      throw e;
    }

    const isFeatured = isFeaturedListing(fields.make, fields.price);
    let carId: number | bigint;
    try {
      carId = db.transaction(() => {
        const result = db.prepare(`
          INSERT INTO cars (dealer_id, make, model, year, price, mileage, location, fuel_type, transmission, description, images, status, featured)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          dealer.id, fields.make, fields.model, fields.year, fields.price, fields.mileage, fields.location,
          fields.fuel_type || 'Petrol', fields.transmission || 'Automatic', fields.description,
          JSON.stringify(resolved.images), status, isFeatured
        );
        if (video_url) {
          db.prepare("INSERT INTO reels (dealer_id, car_id, video_url, caption) VALUES (?, ?, ?, ?)").run(dealer.id, result.lastInsertRowid, video_url, `${fields.make} ${fields.model}`);
        }
        if (SUBSCRIPTION_SYSTEM_ENABLED) {
          db.prepare("UPDATE users SET monthly_car_count = monthly_car_count + 1 WHERE id = ?").run(req.user.id);
        }
        return result.lastInsertRowid;
      })();
    } catch (e) {
      discardCreated(db, config.uploadsDir, resolved.created);
      throw e;
    }

    logActivity("Dealer added car", req.user.id, `Dealer ${dealer.id} added ${fields.make} ${fields.model}`);
    res.json({ success: true, id: carId });
  });

  app.get("/api/dealer/cars", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can access this" });
    
    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });

    const cars = db.prepare("SELECT * FROM cars WHERE dealer_id = ? ORDER BY id DESC").all(dealer.id);
    res.json(cars.map((c: any) => ({ ...presentCar(c), featured: !!c.featured })));
  });

  // Dealer Statistics
  app.get("/api/dealer/stats", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can access this" });
    
    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });

    const totalCars = db.prepare("SELECT COUNT(*) as count FROM cars WHERE dealer_id = ?").get(dealer.id) as any;
    const totalFollowers = db.prepare("SELECT COUNT(*) as count FROM dealer_follows WHERE dealer_id = ?").get(dealer.id) as any;
    
    // Sum of likes from reels associated with this dealer's cars
    const totalLikes = db.prepare(`
      SELECT SUM(reels.likes) as count 
      FROM reels 
      JOIN cars ON reels.car_id = cars.id 
      WHERE cars.dealer_id = ?
    `).get(dealer.id) as any;

    res.json({
      totalCars: totalCars.count || 0,
      totalFollowers: totalFollowers.count || 0,
      totalLikes: totalLikes.count || 0
    });
  });

  // Subscription and Promotion Endpoints
  app.get("/api/user/plan", authenticate, (req: any, res) => {
    const user = db.prepare("SELECT id, plan, monthly_car_count, promotion_usage_count, subscription_start, subscription_end FROM users WHERE id = ?").get(req.user.id) as any;
    if (!user) return res.status(404).json({ error: "User not found" });
    
    const planConfig = getUserPlanInfo(user);
    res.json({
      ...user,
      config: planConfig,
      systemEnabled: SUBSCRIPTION_SYSTEM_ENABLED
    });
  });

  app.post("/api/cars/:id/promote", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can promote cars" });
    
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id) as any;
    const car = db.prepare("SELECT * FROM cars WHERE id = ?").get(req.params.id) as any;
    
    if (!car) return res.status(404).json({ error: "Car not found" });
    
    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (car.dealer_id !== dealer.id) return res.status(403).json({ error: "You can only promote your own cars" });

    if (SUBSCRIPTION_SYSTEM_ENABLED) {
      if (!canPromoteCar(user)) {
        return res.status(403).json({ 
          error: "Promotion limit reached for your plan",
          paidPromotionAvailable: true 
        });
      }
      
      db.prepare("UPDATE cars SET is_promoted = 1, promotion_expires = datetime('now', '+7 days') WHERE id = ?").run(req.params.id);
      db.prepare("UPDATE users SET promotion_usage_count = promotion_usage_count + 1 WHERE id = ?").run(req.user.id);
      
      logActivity("Dealer promoted car", req.user.id, `Dealer ${dealer.id} promoted car ${car.id}`);
      res.json({ success: true, message: "Car promoted successfully for 7 days" });
    } else {
      res.json({ success: true, message: "Promotion system is currently in preview mode" });
    }
  });

  // --- Subscription & Promotion Control Layer ---

  // 1. Change User Plan
  app.post("/api/admin/users/:userId/plan", authenticate, isAdmin, (req: any, res) => {
    const { plan } = req.body;
    const { userId } = req.params;

    if (!(PLANS as any)[plan]) {
      return res.status(400).json({ error: "Invalid plan name" });
    }

    db.prepare("UPDATE users SET plan = ?, subscription_start = datetime('now') WHERE id = ?").run(plan, userId);
    logActivity("Admin changed user plan", req.user.id, `Admin changed user ${userId} plan to ${plan}`);
    res.json({ success: true, message: `User plan updated to ${plan}` });
  });

  // 2. Get User Subscription Info
  app.get("/api/user/subscription", authenticate, (req: any, res) => {
    const user = db.prepare("SELECT id, plan, monthly_car_count, promotion_usage_count, subscription_start, subscription_end FROM users WHERE id = ?").get(req.user.id) as any;
    if (!user) return res.status(404).json({ error: "User not found" });
    
    const planConfig = getUserPlanInfo(user);
    res.json({
      currentPlan: user.plan || 'free',
      carsUsedThisMonth: user.monthly_car_count || 0,
      promotionsUsed: user.promotion_usage_count || 0,
      planLimits: planConfig,
      subscriptionStart: user.subscription_start,
      subscriptionEnd: user.subscription_end,
      systemEnabled: SUBSCRIPTION_SYSTEM_ENABLED
    });
  });

  // 3. Promote Car (Admin/Control version)
  app.post("/api/admin/cars/:carId/promote-for-user/:userId", authenticate, isAdmin, (req: any, res) => {
    const { carId, userId } = req.params;
    
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as any;
    const car = db.prepare("SELECT * FROM cars WHERE id = ?").get(carId) as any;
    
    if (!user) return res.status(404).json({ error: "User not found" });
    if (!car) return res.status(404).json({ error: "Car not found" });

    if (SUBSCRIPTION_SYSTEM_ENABLED) {
      if (!canPromoteCar(user)) {
        return res.status(403).json({ 
          error: "Promotion limit reached for user plan",
          paidPromotionAvailable: true 
        });
      }
      
      db.prepare("UPDATE cars SET is_promoted = 1, promotion_expires = datetime('now', '+7 days') WHERE id = ?").run(carId);
      db.prepare("UPDATE users SET promotion_usage_count = promotion_usage_count + 1 WHERE id = ?").run(userId);
      
      logActivity("Admin promoted car for user", req.user.id, `Admin promoted car ${carId} for user ${userId}`);
      res.json({ success: true, message: "Car promoted successfully" });
    } else {
      // If system is disabled, still allow promotion but don't restrict
      db.prepare("UPDATE cars SET is_promoted = 1, promotion_expires = datetime('now', '+7 days') WHERE id = ?").run(carId);
      res.json({ success: true, message: "Car promoted successfully (System in preview mode)" });
    }
  });

  // 4. Reset Monthly Usage
  app.post("/api/admin/users/:userId/reset-usage", authenticate, isAdmin, (req: any, res) => {
    const { userId } = req.params;
    db.prepare("UPDATE users SET monthly_car_count = 0, promotion_usage_count = 0 WHERE id = ?").run(userId);
    logActivity("Admin reset user usage", req.user.id, `Admin reset usage for user ${userId}`);
    res.json({ success: true, message: "User usage reset successfully" });
  });

  app.post("/api/admin/reset-all-usage", authenticate, isAdmin, (req: any, res) => {
    db.prepare("UPDATE users SET monthly_car_count = 0, promotion_usage_count = 0").run();
    logActivity("Admin reset all users usage", req.user.id, "Admin reset usage for all users");
    res.json({ success: true, message: "All users usage reset successfully" });
  });

  // --- Missing Subscription API Endpoints ---

  // 1. Change Plan
  app.post("/api/subscription/change-plan", authenticate, isAdmin, (req: any, res) => {
    const { userId, plan } = req.body;

    if (!(PLANS as any)[plan]) {
      return res.status(400).json({ error: "Invalid plan name. Must be free, pro, plus, or premium." });
    }

    const result = db.prepare("UPDATE users SET plan = ?, subscription_start = datetime('now') WHERE id = ?").run(plan, userId);
    
    if (result.changes === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    logActivity("Subscription plan changed", req.user.id, `Plan for user ${userId} changed to ${plan}`);
    res.json({ success: true, message: `Plan updated to ${plan} for user ${userId}` });
  });

  // 2. Get Subscription Info
  app.get("/api/subscription/:userId", authenticate, (req: any, res) => {
    const { userId } = req.params;
    
    // Allow users to see their own info, or admins to see anyone's
    if (req.user.id != userId && req.user.role !== 'super_admin') {
      return res.status(403).json({ error: "Unauthorized to view this subscription info" });
    }

    const user = db.prepare("SELECT plan, monthly_car_count, promotion_usage_count FROM users WHERE id = ?").get(userId) as any;
    
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const planConfig = getUserPlanInfo(user);
    
    res.json({
      currentPlan: user.plan || 'free',
      carsPostedThisMonth: user.monthly_car_count || 0,
      promotionsUsed: user.promotion_usage_count || 0,
      limits: planConfig
    });
  });

  // 3. Promote Car
  app.post("/api/subscription/promote", authenticate, (req: any, res) => {
    const { userId, carId } = req.body;

    // Security check: user can only promote for themselves unless admin
    if (req.user.id != userId && req.user.role !== 'super_admin') {
      return res.status(403).json({ error: "Unauthorized to promote for this user" });
    }

    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as any;
    const car = db.prepare("SELECT * FROM cars WHERE id = ?").get(carId) as any;

    if (!user) return res.status(404).json({ error: "User not found" });
    if (!car) return res.status(404).json({ error: "Car not found" });

    // Verify car belongs to the user (via dealer)
    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(userId) as any;
    if (!dealer || car.dealer_id !== dealer.id) {
      return res.status(403).json({ error: "Car does not belong to this user's dealership" });
    }

    if (SUBSCRIPTION_SYSTEM_ENABLED) {
      if (!canPromoteCar(user)) {
        return res.status(403).json({ 
          error: "Promotion limit reached for this plan",
          paidPromotionAvailable: true 
        });
      }

      db.prepare("UPDATE cars SET is_promoted = 1, promotion_expires = datetime('now', '+7 days') WHERE id = ?").run(carId);
      db.prepare("UPDATE users SET promotion_usage_count = promotion_usage_count + 1 WHERE id = ?").run(userId);

      logActivity("Car promoted via API", req.user.id, `Car ${carId} promoted for user ${userId}`);
      res.json({ success: true, message: "Car promoted successfully" });
    } else {
      // If system is disabled, still allow promotion but don't restrict
      db.prepare("UPDATE cars SET is_promoted = 1, promotion_expires = datetime('now', '+7 days') WHERE id = ?").run(carId);
      res.json({ success: true, message: "Car promoted successfully (System in preview mode)" });
    }
  });

  // Follow Dealer
  app.post("/api/dealers/:id/follow", authenticate, (req: any, res) => {
    const dealerId = req.params.id;
    const userId = req.user.id;

    const existing = db.prepare("SELECT * FROM dealer_follows WHERE user_id = ? AND dealer_id = ?").get(userId, dealerId);

    if (existing) {
      db.prepare("DELETE FROM dealer_follows WHERE user_id = ? AND dealer_id = ?").run(userId, dealerId);
      res.json({ followed: false });
    } else {
      if (!db.prepare("SELECT 1 FROM dealers WHERE id = ?").get(dealerId)) return res.status(404).json({ error: "Dealer not found" });
      db.prepare("INSERT INTO dealer_follows (user_id, dealer_id) VALUES (?, ?)").run(userId, dealerId);
      
      // Notify dealer
      const dealer = db.prepare("SELECT user_id FROM dealers WHERE id = ?").get(dealerId) as any;
      if (dealer && dealer.user_id !== userId) {
        createNotification(dealer.user_id, "follow", "قام مستخدم بمتابعة معرضك");
      }
      
      logActivity("User followed dealer", userId, `User ${userId} followed dealer ${dealerId}`);
      res.json({ followed: true });
    }
  });

  app.get("/api/dealers/:id/follow-status", authenticate, (req: any, res) => {
    const dealerId = req.params.id;
    const userId = req.user.id;
    const existing = db.prepare("SELECT * FROM dealer_follows WHERE user_id = ? AND dealer_id = ?").get(userId, dealerId);
    res.json({ followed: !!existing });
  });

  app.put("/api/cars/:id", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can edit cars" });
    
    const dealer = db.prepare("SELECT id, status FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    const car = db.prepare("SELECT dealer_id, status, images, fuel_type, transmission FROM cars WHERE id = ?").get(req.params.id) as any;

    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });
    if (!car) return res.status(404).json({ error: "Car not found" });
    if (car.dealer_id !== dealer.id) return res.status(403).json({ error: "Unauthorized to edit this car" });
    if (dealer.status !== 'active') return res.status(403).json({ error: "Your account is pending approval" });

    // A listing an admin has hidden stays hidden: editing it cannot republish it.
    const status = car.status === 'hidden'
      ? 'hidden'
      : ((CAR_STATUSES as readonly unknown[]).includes(req.body?.status) ? req.body.status : "available");

    let fields;
    try {
      fields = validateCarFields(req.body);
    } catch (e) {
      if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
      throw e;
    }
    const previousImages = parseImageList(car.images);
    let resolved: { images: string[]; created: string[] };
    try {
      resolved = resolveImages(db, config.uploadsDir, mediaLimits, dealer.id, req.body.images, { folder: "cars", existing: previousImages });
    } catch (e) {
      if (e instanceof MediaError) return res.status(e.status).json({ error: e.message });
      throw e;
    }

    try {
      db.prepare(`
        UPDATE cars
        SET make = ?, model = ?, year = ?, price = ?, mileage = ?, location = ?, fuel_type = ?, transmission = ?, description = ?, images = ?, status = ?, featured = ?
        WHERE id = ?
      `).run(
        fields.make, fields.model, fields.year, fields.price, fields.mileage, fields.location,
        fields.fuel_type || car.fuel_type || 'Petrol', fields.transmission || car.transmission || 'Automatic', fields.description,
        JSON.stringify(resolved.images), status, isFeaturedListing(fields.make, fields.price), req.params.id
      );
    } catch (e) {
      discardCreated(db, config.uploadsDir, resolved.created);
      throw e;
    }
    // Photos taken off the listing are deleted once nothing else uses them.
    releaseFiles(db, config.uploadsDir, previousImages.filter((u) => !resolved.images.includes(u)));

    res.json({ success: true });
  });

  app.delete("/api/cars/:id", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can delete cars" });

    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });

    const car = db.prepare("SELECT dealer_id FROM cars WHERE id = ?").get(req.params.id) as any;
    if (!car) return res.status(404).json({ error: "Car not found" });
    if (car.dealer_id !== dealer.id) return res.status(403).json({ error: "Unauthorized to delete this car" });

    try {
      deleteCar(Number(req.params.id));
      res.json({ success: true });
    } catch (e) {
      console.error("[DELETE] Error deleting car:", e);
      res.status(500).json({ error: "Failed to delete car" });
    }
  });

  // Admin Routes
  app.get("/api/admin/stats", authenticate, isAdmin, (req, res) => {
    const totalCars = db.prepare("SELECT COUNT(*) as count FROM cars").get() as any;
    const totalDealers = db.prepare("SELECT COUNT(*) as count FROM dealers").get() as any;
    const totalUsers = db.prepare("SELECT COUNT(*) as count FROM users").get() as any;
    res.json({
      totalCars: totalCars.count,
      totalDealers: totalDealers.count,
      totalUsers: totalUsers.count
    });
  });

  app.get("/api/admin/cars", authenticate, isAdmin, (req, res) => {
    const cars = db.prepare(`
      SELECT cars.*, dealers.name as dealer_name 
      FROM cars 
      JOIN dealers ON cars.dealer_id = dealers.id
      ORDER BY cars.createdAt DESC
    `).all();
    res.json(cars.map(presentCar));
  });

  app.delete("/api/admin/cars/:id", authenticate, isAdmin, (req: any, res) => {
    const car = db.prepare("SELECT make, model FROM cars WHERE id = ?").get(req.params.id) as any;
    if (car) {
      deleteCar(Number(req.params.id));
      logActivity("Admin deleted car", req.user.id, `Admin deleted car: ${car.make} ${car.model} (ID: ${req.params.id})`);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Car not found" });
    }
  });

  app.put("/api/admin/cars/:id/hide", authenticate, isAdmin, (req: any, res) => {
    const result = db.prepare("UPDATE cars SET status = 'hidden' WHERE id = ?").run(req.params.id);
    if (result.changes === 0) return res.status(404).json({ error: "Car not found" });
    logActivity("Admin hid car", req.user.id, `Admin hid car ID: ${req.params.id}`);
    res.json({ success: true });
  });

  app.put("/api/admin/cars/:id/unhide", authenticate, isAdmin, (req: any, res) => {
    const result = db.prepare("UPDATE cars SET status = 'available' WHERE id = ? AND status = 'hidden'").run(req.params.id);
    if (result.changes === 0) return res.status(404).json({ error: "Hidden car not found" });
    logActivity("Admin unhid car", req.user.id, `Admin unhid car ID: ${req.params.id}`);
    res.json({ success: true });
  });

  app.get("/api/admin/dealers", authenticate, isAdmin, (req, res) => {
    const { status } = req.query;
    let query = `
      SELECT d.*, u.email, (SELECT COUNT(*) FROM cars WHERE dealer_id = d.id) as car_count
      FROM dealers d
      JOIN users u ON d.user_id = u.id
    `;
    const params: any[] = [];
    
    if (status) {
      query += " WHERE d.status = ?";
      params.push(status);
    } else {
      // Erased accounts are not managed any more.
      query += " WHERE d.status != 'deleted'";
    }

    const dealers = db.prepare(query).all(...params) as any[];
    res.json(dealers.map(presentDealer));
  });

  app.put("/api/admin/dealers/:id/approve", authenticate, isAdmin, (req: any, res) => {
    const dealer = db.prepare("SELECT name, user_id FROM dealers WHERE id = ?").get(req.params.id) as any;
    if (dealer) {
      db.prepare("UPDATE dealers SET status = 'active' WHERE id = ?").run(req.params.id);
      // Restores accounts suspended by the old mechanism (is_verified = 0); never lifts a ban (-1).
      db.prepare("UPDATE users SET is_verified = 1 WHERE id = ? AND is_verified = 0").run(dealer.user_id);
      logActivity("Admin approved dealer", req.user.id, `Admin approved dealer: ${dealer.name} (ID: ${req.params.id})`);
      createNotification(dealer.user_id, "approval", "تمت الموافقة على حساب المعرض الخاص بك بنجاح!");
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Dealer not found" });
    }
  });

  app.put("/api/admin/dealers/:id/reject", authenticate, isAdmin, (req: any, res) => {
    const dealer = db.prepare("SELECT name, user_id FROM dealers WHERE id = ?").get(req.params.id) as any;
    if (dealer) {
      db.prepare("UPDATE dealers SET status = 'rejected' WHERE id = ?").run(req.params.id);
      logActivity("Admin rejected dealer", req.user.id, `Admin rejected dealer: ${dealer.name} (ID: ${req.params.id})`);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Dealer not found" });
    }
  });

  app.put("/api/admin/dealers/:id/suspend", authenticate, isAdmin, (req: any, res) => {
    const dealer = db.prepare("SELECT name, user_id FROM dealers WHERE id = ?").get(req.params.id) as any;
    if (dealer) {
      // Suspension lives on the dealer record. (Marking the user "unverified",
      // as before, let the dealer lift it by repeating email verification.)
      db.prepare("UPDATE dealers SET status = 'suspended' WHERE id = ?").run(req.params.id);
      bumpTokenVersion(db, dealer.user_id);
      logActivity("Admin suspended dealer", req.user.id, `Admin suspended dealer: ${dealer.name} (ID: ${req.params.id})`);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Dealer not found" });
    }
  });

  app.delete("/api/admin/dealers/:id", authenticate, isAdmin, (req: any, res) => {
    const dealer = db.prepare("SELECT d.name, d.user_id, d.status, u.role FROM dealers d JOIN users u ON u.id = d.user_id WHERE d.id = ?").get(req.params.id) as any;
    if (!dealer || dealer.status === 'deleted') return res.status(404).json({ error: "Dealer not found" });
    if (dealer.role === 'super_admin') return res.status(400).json({ error: "Administrator accounts cannot be deleted" });
    // The same erasure as a dealer deleting their own account: one transaction
    // (all or nothing), listings hidden, personal data and media removed.
    closeAccount(dealer.user_id);
    logActivity("Admin deleted dealer", req.user.id, `Admin deleted dealer ID: ${req.params.id}`);
    res.json({ success: true });
  });

  app.get("/api/admin/users", authenticate, isAdmin, (req, res) => {
    const users = db.prepare("SELECT id, name, email, role, is_verified FROM users").all();
    res.json(users);
  });

  app.put("/api/admin/users/:id/ban", authenticate, isAdmin, (req: any, res) => {
    const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(req.params.id) as any;
    if (!target) return res.status(404).json({ error: "User not found" });
    if (target.role === 'super_admin') return res.status(400).json({ error: "Administrator accounts cannot be banned" });
    db.prepare("UPDATE users SET is_verified = -1 WHERE id = ?").run(req.params.id);
    bumpTokenVersion(db, req.params.id);
    logActivity("Admin banned user", req.user.id, `Admin banned user ID: ${req.params.id}`);
    res.json({ success: true });
  });

  app.delete("/api/admin/users/:id", authenticate, isAdmin, (req: any, res) => {
    const target = db.prepare("SELECT id, role FROM users WHERE id = ?").get(req.params.id) as any;
    if (!target) return res.status(404).json({ error: "User not found" });
    if (target.role === 'super_admin') return res.status(400).json({ error: "Administrator accounts cannot be deleted" });
    // Erased and closed rather than removed: activity, reports and orders keep
    // pointing at the (now anonymous) row, so nothing else breaks.
    closeAccount(target.id);
    logActivity("Admin deleted user", req.user.id, `Admin deleted user ID: ${req.params.id}`);
    res.json({ success: true });
  });

  app.get("/api/admin/activity", authenticate, isAdmin, (req, res) => {
    const activity = db.prepare(`
      SELECT activity_log.*, users.name as user_name
      FROM activity_log
      LEFT JOIN users ON activity_log.user_id = users.id
      ORDER BY activity_log.created_at DESC
    `).all();
    res.json(activity);
  });

  // Reels API
  // A reel's video must be a file this server stored through /api/reels/upload.
  function isUploadedReelUrl(value: unknown): value is string {
    return typeof value === "string" && /^\/uploads\/reels\/[A-Za-z0-9._-]+$/.test(value);
  }

  // The role, showroom status, quota and free space are checked before a
  // single byte is stored (mediaGate); a refused or failed upload leaves no file.
  app.post(
    "/api/reels/upload",
    authenticate,
    mediaGate,
    receiveFiles(upload.single("video"), (head) => looksLikeVideo(head), "Only .mp4 and .mov videos are allowed"),
    (req: any, res) => {
      if (!req.file) return res.status(400).json({ error: "No video file uploaded" });
      const videoUrl = `/uploads/reels/${req.file.filename}`;
      recordFile(db, videoUrl, req.mediaDealerId, req.file.size);
      res.json({ video_url: videoUrl });
    }
  );

  app.get("/api/reels", (req: any, res) => {
    const authHeader = req.headers.authorization;
    let userId = null;
    if (authHeader) {
      try {
        const token = authHeader.split(" ")[1];
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        userId = decoded.id;
      } catch (e) {}
    }

    const reels = db.prepare(`
      SELECT r.*, d.name as dealer_name, d.logo as dealer_logo, c.make, c.model,
             (SELECT COUNT(*) FROM reel_likes WHERE reel_id = r.id AND user_id = ?) as is_liked
      FROM reels r
      JOIN dealers d ON r.dealer_id = d.id
      LEFT JOIN cars c ON r.car_id = c.id
      WHERE d.status = 'active' AND (r.car_id IS NULL OR c.status IS NULL OR c.status != 'hidden')
      ORDER BY r.created_at DESC
    `).all(userId) as any[];
    res.json(reels.map((r) => ({ ...r, caption: r.caption ?? "" })));
  });

  app.post("/api/reels", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can upload reels" });
    
    const dealer = db.prepare("SELECT id, status FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });
    if (dealer.status !== 'active') return res.status(403).json({ error: "Your account is pending approval" });

    const { video_url, caption, car_id } = req.body || {};
    if (!ownUploadedReel(video_url, dealer.id)) return res.status(400).json({ error: "Invalid video" });
    if (car_id) {
      const car = db.prepare("SELECT id FROM cars WHERE id = ? AND dealer_id = ?").get(car_id, dealer.id);
      if (!car) return res.status(404).json({ error: "Car not found for this dealer" });
    }

    const result = db.prepare(`
      INSERT INTO reels (dealer_id, video_url, caption, car_id)
      VALUES (?, ?, ?, ?)
    `).run(dealer.id, video_url, typeof caption === "string" ? caption.slice(0, 500) : "", car_id || null);

    res.json({ id: result.lastInsertRowid });
  });

  // A dealer's own reels (the public feed only shows active dealers').
  app.get("/api/dealer/reels", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can access this" });
    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });
    res.json(db.prepare(`
      SELECT r.*, c.make, c.model FROM reels r
      LEFT JOIN cars c ON r.car_id = c.id
      WHERE r.dealer_id = ? ORDER BY r.created_at DESC
    `).all(dealer.id));
  });

  app.delete("/api/reels/:id", authenticate, (req: any, res) => {
    if (req.user.role !== 'dealer') return res.status(403).json({ error: "Only dealers can delete reels" });
    const dealer = db.prepare("SELECT id FROM dealers WHERE user_id = ?").get(req.user.id) as any;
    if (!dealer) return res.status(404).json({ error: "Dealer profile not found" });
    const reel = db.prepare("SELECT id, dealer_id, video_url FROM reels WHERE id = ?").get(req.params.id) as any;
    if (!reel) return res.status(404).json({ error: "Reel not found" });
    if (reel.dealer_id !== dealer.id) return res.status(403).json({ error: "Unauthorized to delete this reel" });

    db.transaction(() => {
      db.prepare("DELETE FROM reel_likes WHERE reel_id = ?").run(reel.id);
      db.prepare("DELETE FROM reels WHERE id = ?").run(reel.id);
    })();
    // Remove the file too, unless another reel still uses it.
    releaseFiles(db, config.uploadsDir, [reel.video_url]);
    res.json({ success: true });
  });

  app.post("/api/reels/:id/view", (req, res) => {
    db.prepare("UPDATE reels SET views = views + 1 WHERE id = ?").run(req.params.id);
    res.json({ success: true });
  });

  app.post("/api/reels/:id/like", authenticate, (req: any, res) => {
    const reelId = req.params.id;
    const userId = req.user.id;

    const existing = db.prepare("SELECT * FROM reel_likes WHERE user_id = ? AND reel_id = ?").get(userId, reelId);

    if (existing) {
      db.prepare("DELETE FROM reel_likes WHERE user_id = ? AND reel_id = ?").run(userId, reelId);
      db.prepare("UPDATE reels SET likes = MAX(0, likes - 1) WHERE id = ?").run(reelId);
      res.json({ success: true, liked: false });
    } else {
      if (!db.prepare("SELECT 1 FROM reels WHERE id = ?").get(reelId)) return res.status(404).json({ error: "Reel not found" });
      db.prepare("INSERT INTO reel_likes (user_id, reel_id) VALUES (?, ?)").run(userId, reelId);
      db.prepare("UPDATE reels SET likes = likes + 1 WHERE id = ?").run(reelId);
      res.json({ success: true, liked: true });
    }
  });

  // WhatsApp Cooldown
  app.post("/api/contact/whatsapp-click", cooldownMiddleware("whatsapp_click", 5), (req, res) => {
    res.json({ success: true });
  });

  // An API route or uploaded file that does not exist is a JSON 404, never the
  // website's index page with status 200.
  app.use(["/api", "/uploads"], (req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Vite middleware for development
  // Async route handlers must not be able to crash the process (see makeAsyncSafe).
  makeAsyncSafe((app as any)._router);

  if (config.isTest) {
    // Tests exercise the API only.
  } else if (!config.isProduction) {
    console.log("Initializing Vite middleware...");
    try {
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
      console.log("Vite middleware initialized successfully.");
    } catch (e) {
      console.error("Failed to initialize Vite middleware:", e);
    }
  } else {
    console.log("Serving static files from dist...");
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  // Last resort: malformed JSON, oversized bodies and unexpected failures get
  // a JSON answer with no stack trace or internal detail.
  app.use((err: any, req: any, res: any, next: any) => {
    if (res.headersSent) return next(err);
    const status = Number(err?.status || err?.statusCode) || 500;
    if (status >= 500) {
      console.error(`Unhandled error on ${req.method} ${req.path}:`, err);
      return res.status(500).json({ error: "Internal server error" });
    }
    const message = err?.type === "entity.parse.failed" ? "Invalid JSON body"
      : err?.type === "entity.too.large" ? "Request body is too large"
      : "Bad request";
    res.status(status).json({ error: message });
  });

  // Idle connections stay open longer than the proxy in front keeps them. With
  // Node's 5 seconds, the proxy could reuse a connection just as it closed here,
  // and a visitor's request failed at random.
  server.keepAliveTimeout = 75_000;
  server.headersTimeout = 80_000;
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server is running and listening on http://0.0.0.0:${PORT}`);
  });
}

console.log("Executing startServer()...");
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

startServer().catch(err => {
  console.error("Critical error during server startup:", err);
  // Exit so the hosting platform sees the failure instead of a process that never listens.
  process.exit(1);
});
