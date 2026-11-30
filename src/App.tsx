import React, { useState, useEffect, lazy, Suspense } from "react";
import { HomeScreen } from "./screens/HomeScreen";
import { DetailsScreen } from "./screens/DetailsScreen";
import { ReelsScreen } from "./screens/ReelsScreen";
import { FavoritesScreen } from "./screens/FavoritesScreen";
import { DealerScreen } from "./screens/DealerScreen";
import { AuthScreen } from "./screens/AuthScreen";
import { ProfileScreen } from "./screens/ProfileScreen";
import { SmartAIScreen } from "./screens/SmartAIScreen";
import { FeaturedCarsScreen } from "./screens/FeaturedCarsScreen";
import { AllDealersScreen } from "./screens/AllDealersScreen";
import { SearchResultsScreen } from "./screens/SearchResultsScreen";
import { PartDetailsScreen } from "./screens/PartDetailsScreen";
import { UnifiedSearchScreen } from "./screens/UnifiedSearchScreen";
import { BottomNav } from "./components/BottomNav";
import { Car, Part, User } from "./types";
import { api, SESSION_EXPIRED_EVENT } from "./services/api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { AnimatePresence, motion } from "motion/react";
import { Language, translations } from "./constants/translations";
import { Languages } from "lucide-react";

// Dashboards, forms and secondary pages load on first use, keeping the first page small.
const AddCarScreen = lazy(() => import("./screens/AddCarScreen").then((m) => ({ default: m.AddCarScreen })));
const AddReelScreen = lazy(() => import("./screens/AddReelScreen").then((m) => ({ default: m.AddReelScreen })));
const DealerDashboard = lazy(() => import("./screens/DealerDashboard").then((m) => ({ default: m.DealerDashboard })));
const AdminDashboard = lazy(() => import("./screens/AdminDashboard").then((m) => ({ default: m.AdminDashboard })));
const NotificationsScreen = lazy(() => import("./screens/NotificationsScreen").then((m) => ({ default: m.NotificationsScreen })));
const PrivacySecurityScreen = lazy(() => import("./screens/PrivacySecurityScreen").then((m) => ({ default: m.PrivacySecurityScreen })));
const SettingsScreen = lazy(() => import("./screens/SettingsScreen").then((m) => ({ default: m.SettingsScreen })));
const TermsScreen = lazy(() => import("./screens/TermsScreen").then((m) => ({ default: m.TermsScreen })));
const PrivacyScreen = lazy(() => import("./screens/PrivacyScreen").then((m) => ({ default: m.PrivacyScreen })));
const ContactScreen = lazy(() => import("./screens/ContactScreen").then((m) => ({ default: m.ContactScreen })));
const SubscriptionPlans = lazy(() => import("./screens/SubscriptionPlans").then((m) => ({ default: m.SubscriptionPlans })));
const MultiBranchDashboard = lazy(() => import("./screens/MultiBranchDashboard").then((m) => ({ default: m.MultiBranchDashboard })));
const ChainDashboard = lazy(() => import("./screens/ChainDashboard").then((m) => ({ default: m.ChainDashboard })));
const ImporterDashboard = lazy(() => import("./screens/ImporterDashboard").then((m) => ({ default: m.ImporterDashboard })));
const OfficialAgentDashboard = lazy(() => import("./screens/OfficialAgentDashboard").then((m) => ({ default: m.OfficialAgentDashboard })));
const PartsDashboard = lazy(() => import("./screens/PartsDashboard").then((m) => ({ default: m.PartsDashboard })));
const AddPartScreen = lazy(() => import("./screens/AddPartScreen").then((m) => ({ default: m.AddPartScreen })));
const DeleteAccountScreen = lazy(() => import("./screens/DeleteAccountScreen").then((m) => ({ default: m.DeleteAccountScreen })));

type Screen = "home" | "reels" | "favorites" | "profile" | "details" | "dealer" | "add-car" | "add-reel" | "dealer-dashboard" | "smart-ai" | "admin" | "notifications" | "privacy-security" | "settings" | "terms" | "privacy" | "contact" | "featured-cars" | "all-dealers" | "subscription-plans" | "search-results" | "multi-branch-dashboard" | "chain-dashboard" | "importer-dashboard" | "official-agent-dashboard" | "parts-dashboard" | "add-part" | "part-details" | "unified-search" | "delete-account"; // UPDATED

// Screens that render their own full-page chrome (own header/back button) and should
// not show the bottom tab bar. Kept as a Set (rather than an inline &&-chain) so new
// screens can be added without risking a mis-edit of the existing chain.
const NO_BOTTOM_NAV_SCREENS = new Set<Screen>([
  "details", "dealer", "add-car", "add-reel", "smart-ai", "admin", "notifications",
  "privacy-security", "settings", "terms", "privacy", "contact", "delete-account", "featured-cars",
  "all-dealers", "search-results",
  "multi-branch-dashboard", "chain-dashboard", "importer-dashboard", "official-agent-dashboard",
  "parts-dashboard", "add-part", "part-details", "unified-search",
]);

// Screens with nothing to show once signed out: they lead to the login screen.
const SIGNED_IN_SCREENS = new Set<Screen>([
  "add-car", "add-reel", "add-part", "dealer-dashboard", "multi-branch-dashboard", "chain-dashboard",
  "importer-dashboard", "official-agent-dashboard", "parts-dashboard", "subscription-plans",
]);

export default function App() {
  const [activeTab, setActiveTab] = useState<Screen>("home");
  const [selectedCarId, setSelectedCarId] = useState<number | null>(null);
  const [selectedReelId, setSelectedReelId] = useState<number | null>(null);
  const [editingCar, setEditingCar] = useState<Car | null>(null);
  const [selectedDealerId, setSelectedDealerId] = useState<number | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [favorites, setFavorites] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [lang, setLang] = useState<Language>("ar");
  const [isFeedMode, setIsFeedMode] = useState(false);
  const [dashboardSection, setDashboardSection] = useState<'cars' | 'profile'>('cars');
  const [appSearchQuery, setAppSearchQuery] = useState("");
  const [selectedPartId, setSelectedPartId] = useState<number | null>(null);
  const [editingPart, setEditingPart] = useState<Part | null>(null);
  // Where each opened listing or showroom was opened from, so Back returns there.
  const [backStack, setBackStack] = useState<{ tab: Screen; carId: number | null; dealerId: number | null }[]>([]);
  const [authNotice, setAuthNotice] = useState("");

  const t = translations[lang];

  useEffect(() => {
    const storedUser = localStorage.getItem("user");
    const token = localStorage.getItem("token");
    const storedLang = localStorage.getItem("lang") as Language;
    if (storedLang) setLang(storedLang);
    let savedUser: User | null = null;
    try {
      savedUser = storedUser ? JSON.parse(storedUser) : null;
    } catch {
      localStorage.removeItem("user"); // unreadable: signed out rather than a blank page
    }
    if (savedUser && token) {
      setUser(savedUser);
      fetchFavorites();
      // Keep an active session alive. A session the server ended is signed out
      // by the SESSION_EXPIRED_EVENT listener below.
      api.auth.refreshSession();
    }
    
    if (window.location.pathname === "/admin") {
      setActiveTab("admin");
    }

    // Handle deep links
    const path = window.location.pathname;
    if (path.startsWith("/car/")) {
      const id = parseInt(path.split("/")[2]);
      if (!isNaN(id)) {
        setSelectedCarId(id);
        setActiveTab("details");
      }
    }

    if (path.startsWith("/reels/")) {
      const id = parseInt(path.split("/")[2]);
      if (!isNaN(id)) {
        setSelectedReelId(id);
        setActiveTab("reels");
      }
    }
    if (path.startsWith("/part/")) {
      const id = parseInt(path.split("/")[2]);
      if (!isNaN(id)) {
        setSelectedPartId(id);
        setActiveTab("part-details");
      }
    }

    // Public pages that Google Play and other sites link to directly.
    const publicPages: Record<string, Screen> = {
      "/privacy": "privacy",
      "/privacy-policy": "privacy",
      "/terms": "terms",
      "/contact": "contact",
      "/delete-account": "delete-account",
    };
    const publicPage = publicPages[path.replace(/\/+$/, "") || "/"];
    if (publicPage) setActiveTab(publicPage);
    const langParam = new URLSearchParams(window.location.search).get("lang");
    if (langParam === "ar" || langParam === "en") setLang(langParam);

    if (path === "/search" || path === "/search-results") {
      const urlParams = new URLSearchParams(window.location.search);
      const q = urlParams.get('q');
      if (q) {
        setAppSearchQuery(q);
        setActiveTab("search-results");
      }
    }
    
    setLoading(false);
  }, []);

  useEffect(() => {
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    localStorage.setItem("lang", lang);
  }, [lang]);

  // The server ended this session (password changed elsewhere, banned, expired).
  useEffect(() => {
    const onExpired = () => {
      localStorage.removeItem("user");
      localStorage.removeItem("token");
      setUser(null);
      setFavorites([]);
      setAuthNotice(translations[lang].sessionExpired);
      // Visitors stay on public pages (a shared listing link, for example).
      setActiveTab(current => (SIGNED_IN_SCREENS.has(current) ? "profile" : current));
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [lang]);

  const toggleLanguage = () => {
    setLang(prev => prev === "ar" ? "en" : "ar");
  };

  const fetchFavorites = async () => {
    try {
      const favs = await api.favorites.getAll();
      setFavorites(favs.map(f => f.id));
    } catch (e) {
      console.error("Failed to fetch favorites");
    }
  };

  const handleLogin = (user: User, token: string) => {
    localStorage.setItem("user", JSON.stringify(user));
    localStorage.setItem("token", token);
    setUser(user);
    setAuthNotice("");
    fetchFavorites();
  };

  const handleLogout = () => {
    localStorage.removeItem("user");
    localStorage.removeItem("token");
    setUser(null);
    setFavorites([]);
    setActiveTab("home");
  };

  const toggleFavorite = async (carId: number) => {
    if (!user) {
      setActiveTab("profile");
      return;
    }
    try {
      // The server's answer decides, so the heart always shows what is saved.
      const { removed } = await api.favorites.toggle(carId);
      setFavorites(prev => {
        const others = prev.filter(id => id !== carId);
        return removed ? others : [...others, carId];
      });
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const rememberScreen = () =>
    setBackStack(prev => [...prev, { tab: activeTab, carId: selectedCarId, dealerId: selectedDealerId }]);

  const goBack = () => {
    const previous = backStack[backStack.length - 1];
    setBackStack(prev => prev.slice(0, -1));
    setSelectedCarId(previous?.carId ?? null);
    setSelectedDealerId(previous?.dealerId ?? null);
    setActiveTab(previous?.tab ?? "home");
  };

  const openTab = (tab: Screen) => {
    setBackStack([]);
    setActiveTab(tab);
  };

  const openCar = (id: number) => {
    rememberScreen();
    setSelectedCarId(id);
    setActiveTab("details");
  };

  const navigateToDetails = (car: Car) => openCar(car.id);

  const navigateToDealer = (id: number) => {
    rememberScreen();
    setSelectedDealerId(id);
    setActiveTab("dealer");
  };

  const navigateToReel = (id: number) => {
    setSelectedReelId(id);
    setActiveTab("reels");
  };

  if (loading) return null;

  const renderScreen = () => {
    switch (activeTab) {
      case "home":
        return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} user={user} />;
      case "reels":
        return <ReelsScreen onCarClick={openCar} onDealerClick={navigateToDealer} initialReelId={selectedReelId} user={user} onLoginRequired={() => openTab("profile")} t={t} />;
      case "favorites":
        if (!user) return <AuthScreen key={authNotice} onSuccess={handleLogin} t={t} notice={authNotice} />;
        return <FavoritesScreen onCarClick={navigateToDetails} favorites={favorites} toggleFavorite={toggleFavorite} t={t} user={user} />;
      case "profile":
        if (!user) return <AuthScreen key={authNotice} onSuccess={handleLogin} t={t} notice={authNotice} />;
        return (
          <ProfileScreen 
            user={user} 
            onLogout={handleLogout} 
            t={t} 
            onAddCar={() => { setEditingCar(null); setActiveTab("add-car"); }} 
            onDealerDashboard={(section = 'cars') => { setDashboardSection(section); setActiveTab("dealer-dashboard"); }}
            onNavigate={setActiveTab}
          />
        );
      case "dealer-dashboard":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return (
          <DealerDashboard 
            user={user} 
            onBack={() => setActiveTab("profile")} 
            onAddCar={() => { setEditingCar(null); setActiveTab("add-car"); }}
            onAddReel={() => setActiveTab("add-reel")}
            onEditCar={(car) => { setEditingCar(car); setActiveTab("add-car"); }}
            t={t}
            initialSection={dashboardSection}
          />
        );
      case "multi-branch-dashboard":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return (
          <MultiBranchDashboard
            user={user}
            onBack={() => setActiveTab("profile")}
            onAddCar={() => { setEditingCar(null); setActiveTab("add-car"); }}
            t={t}
          />
        );
      case "chain-dashboard":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return <ChainDashboard user={user} onBack={() => setActiveTab("profile")} t={t} />;
      case "importer-dashboard":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return <ImporterDashboard user={user} onBack={() => setActiveTab("profile")} t={t} />;
      case "official-agent-dashboard":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return <OfficialAgentDashboard user={user} onBack={() => setActiveTab("profile")} t={t} />;
      case "parts-dashboard":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return (
          <PartsDashboard
            user={user}
            onBack={() => setActiveTab("profile")}
            onAddPart={() => { setEditingPart(null); setActiveTab("add-part"); }}
            onEditPart={(part) => { setEditingPart(part); setActiveTab("add-part"); }}
          />
        );
      case "add-part":
        if (!user || user.role !== 'dealer') return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onFeedModeChange={setIsFeedMode} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} />;
        return (
          <AddPartScreen
            onBack={() => setActiveTab("parts-dashboard")}
            onSuccess={() => setActiveTab("parts-dashboard")}
            initialPart={editingPart || undefined}
          />
        );
      case "part-details":
        return selectedPartId ? (
          <PartDetailsScreen partId={selectedPartId} onBack={() => setActiveTab("home")} />
        ) : null;
      case "unified-search":
        return (
          <UnifiedSearchScreen
            onBack={() => setActiveTab("home")}
            onCarClick={navigateToDetails}
            onPartClick={(part) => { setSelectedPartId(part.id); setActiveTab("part-details"); }}
            favorites={favorites}
            toggleFavorite={toggleFavorite}
            t={t}
            user={user}
          />
        );
      case "add-car":
        return (
          <AddCarScreen
            onBack={() => setActiveTab(editingCar ? "dealer-dashboard" : "profile")}
            onSuccess={() => setActiveTab(editingCar ? "dealer-dashboard" : "home")} 
            t={t} 
            initialCar={editingCar || undefined}
          />
        );
      case "add-reel":
        return (
          <AddReelScreen
            onBack={() => setActiveTab("dealer-dashboard")}
            onSuccess={() => setActiveTab("reels")}
            t={t}
          />
        );
      case "details":
        return selectedCarId ? (
          <DetailsScreen 
            carId={selectedCarId}
            onBack={goBack} 
            onDealerClick={navigateToDealer}
            isFavorite={favorites.includes(selectedCarId)}
            toggleFavorite={toggleFavorite}
            t={t}
            user={user}
          />
        ) : null;
      case "dealer":
        return selectedDealerId ? (
          <DealerScreen 
            dealerId={selectedDealerId} 
            onBack={goBack} 
            onCarClick={navigateToDetails}
            onReelClick={navigateToReel}
            favorites={favorites}
            toggleFavorite={toggleFavorite}
            t={t}
            user={user}
          />
        ) : null;
      case "smart-ai":
        return (
          <SmartAIScreen
            onBack={() => setActiveTab("home")}
            onCarClick={navigateToDetails}
            favorites={favorites}
            toggleFavorite={toggleFavorite}
            t={t}
            user={user}
          />
        );
      case "admin":
        if (!user || user.role !== 'super_admin') {
          return <AuthScreen key={authNotice} onSuccess={handleLogin} t={t} notice={authNotice} />;
        }
        return <AdminDashboard user={user} onLogout={handleLogout} t={t} />;
      case "notifications":
        if (!user) return <AuthScreen key={authNotice} onSuccess={handleLogin} t={t} notice={authNotice} />;
        return <NotificationsScreen onBack={() => setActiveTab("profile")} t={t} />;
      case "privacy-security":
        if (!user) return <AuthScreen key={authNotice} onSuccess={handleLogin} t={t} notice={authNotice} />;
        return <PrivacySecurityScreen onBack={() => setActiveTab("profile")} t={t} onLogout={handleLogout} />;
      case "settings":
        return <SettingsScreen onBack={() => setActiveTab("profile")} t={t} lang={lang} toggleLanguage={toggleLanguage} />;
      case "terms":
        return <TermsScreen onBack={() => setActiveTab("home")} />;
      case "privacy":
        return (
          <PrivacyScreen
            onBack={() => setActiveTab("home")}
            lang={lang}
            toggleLanguage={toggleLanguage}
            onDeleteAccount={() => setActiveTab("delete-account")}
          />
        );
      case "delete-account":
        return (
          <DeleteAccountScreen
            onBack={() => setActiveTab("home")}
            onOpenPrivacy={() => setActiveTab("privacy")}
            onForgotPassword={() => setActiveTab("profile")}
            onDeleted={(email) => {
              // The deleted account must not stay signed in here; another
              // signed-in account is left alone.
              if (user && user.email?.toLowerCase() === email.toLowerCase()) {
                localStorage.removeItem("user");
                localStorage.removeItem("token");
                setUser(null);
                setFavorites([]);
              }
            }}
            lang={lang}
            toggleLanguage={toggleLanguage}
          />
        );
      case "contact":
        return <ContactScreen onBack={() => setActiveTab("home")} />;
      case "featured-cars":
        return <FeaturedCarsScreen onBack={() => setActiveTab("home")} onCarClick={navigateToDetails} favorites={favorites} toggleFavorite={toggleFavorite} t={t} user={user} />; // UPDATED
      case "all-dealers":
        return <AllDealersScreen onBack={() => setActiveTab("home")} onDealerClick={navigateToDealer} t={t} />;
      case "subscription-plans": // ADDED
        return <SubscriptionPlans onBack={() => setActiveTab("profile")} user={user} />;
      case "search-results":
        return (
          <SearchResultsScreen 
            query={appSearchQuery}
            onBack={() => setActiveTab("home")}
            onCarClick={navigateToDetails}
            favorites={favorites}
            toggleFavorite={toggleFavorite}
            t={t}
            user={user}
          />
        );
      default:
        return <HomeScreen onCarClick={navigateToDetails} onDealerClick={navigateToDealer} favorites={favorites} toggleFavorite={toggleFavorite} t={t} toggleLanguage={toggleLanguage} onSmartAIClick={() => setActiveTab("smart-ai")} onNavigate={setActiveTab} user={user} />; // UPDATED
    }
  };

  return (
    <div className={`bg-white min-h-screen font-sans selection:bg-black selection:text-white ${lang === 'ar' ? 'font-arabic' : ''}`}>
      <AnimatePresence mode="wait">
        <motion.div
          key={activeTab + (selectedCarId || "") + (selectedDealerId || "") + lang}
          initial={{ opacity: 0, x: lang === 'ar' ? -10 : 10 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: lang === 'ar' ? 10 : -10 }}
          transition={{ duration: 0.2 }}
        >
          <ErrorBoundary>
            <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
              {renderScreen()}
            </Suspense>
          </ErrorBoundary>
        </motion.div>
      </AnimatePresence>
      
      {!NO_BOTTOM_NAV_SCREENS.has(activeTab) && !isFeedMode && (
        <BottomNav activeTab={NO_BOTTOM_NAV_SCREENS.has(activeTab) ? "home" : activeTab} setActiveTab={openTab} t={t} />
      )}
    </div>
  );
}

