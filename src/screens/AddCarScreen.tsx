import React, { useState, useEffect } from "react";
import { ChevronLeft, Camera, Video, Loader2, Car as CarIcon } from "lucide-react";
import { api } from "../services/api";
import { uploadImages } from "../services/imageUpload";
import { subscriptionsEnabled } from "../constants/config";
import { canonicalOption, FUELS, GEARBOXES, optionLabel } from "../constants/carOptions";
import { Car, User } from "../types";

interface AddCarScreenProps {
  onBack: () => void;
  onSuccess: () => void;
  t: any;
  initialCar?: Car;
}

export const AddCarScreen: React.FC<AddCarScreenProps> = ({ onBack, onSuccess, t, initialCar }) => {
  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState({
    make: "",
    model: "",
    year: new Date().getFullYear(),
    price: "",
    location: "",
    mileage: "",
    description: "",
    fuel_type: "Petrol",
    transmission: "Automatic",
    status: "available" as "available" | "reserved" | "sold",
  });
  // A new listing can come with a reel video, uploaded when the form is sent.
  const [video, setVideo] = useState<File | null>(null);
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [userSubscription, setUserSubscription] = useState<any>(null);

  useEffect(() => {
    if (subscriptionsEnabled) {
      fetchSubscription();
    }
    if (initialCar) {
      setFormData({
        make: initialCar.make,
        model: initialCar.model,
        year: initialCar.year,
        price: initialCar.price.toString(),
        location: initialCar.location || "",
        mileage: initialCar.mileage?.toString() ?? "",
        description: initialCar.description || "",
        fuel_type: canonicalOption(initialCar.fuel_type) || "Petrol",
        transmission: canonicalOption(initialCar.transmission) || "Automatic",
        status: initialCar.status || "available",
      });
      setImages(initialCar.images);
    }
  }, [initialCar]);

  const fetchSubscription = async () => {
    try {
      const storedUser = localStorage.getItem("user");
      if (storedUser) {
        const user = JSON.parse(storedUser);
        const data = await api.subscription.getSubscription(user.id);
        setUserSubscription(data);
      }
    } catch (error) {
      console.error("Failed to fetch subscription info:", error);
    }
  };

  // Photos are uploaded as soon as they are picked; the listing stores their paths.
  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    const remainingSlots = 10 - images.length;
    const filesToProcess = Array.from(files as FileList).slice(0, remainingSlots);
    e.target.value = "";
    if (filesToProcess.length === 0) return;

    setLoading(true);
    try {
      const uploaded = await uploadImages(filesToProcess);
      setImages(prev => [...prev, ...uploaded].slice(0, 10));
    } catch (error: any) {
      alert(error.message || "فشل رفع الصور. يرجى المحاولة مرة أخرى.");
    } finally {
      setLoading(false);
    }
  };

  const handleVideoPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!["video/mp4", "video/quicktime"].includes(file.type) || file.size > 100 * 1024 * 1024) {
      alert(t.videoRejected);
      return;
    }
    setVideo(file);
    setUploadedVideoUrl("");
  };

  const removeImage = (index: number) => {
    setImages(prev => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      let videoUrl = uploadedVideoUrl;
      if (!initialCar && video && !videoUrl) {
        videoUrl = (await api.reels.uploadVideo(video)).video_url;
        setUploadedVideoUrl(videoUrl); // sending the form again does not upload it twice
      }
      const carData = {
        ...formData,
        ...(videoUrl ? { video_url: videoUrl } : {}),
        price: parseInt(formData.price),
        year: parseInt(formData.year.toString()),
        mileage: parseInt(formData.mileage),
        images: images,
      };

      if (initialCar) {
        await api.cars.update(initialCar.id, carData);
      } else {
        await api.cars.create(carData);
      }
      onSuccess();
    } catch (error: any) {
      alert(error.message || t.actionFailed);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-white pb-12">
      <header className="px-6 pt-12 pb-6 flex items-center gap-4 border-b border-gray-50 sticky top-0 bg-white z-10">
        <button onClick={onBack} className="p-2 hover:bg-gray-50 rounded-xl transition-colors">
          <ChevronLeft size={24} className="rtl:rotate-180" />
        </button>
        <h1 className="text-xl font-black text-gray-900 tracking-tight">{initialCar ? t.editCar : t.addCar}</h1>
      </header>
      
      {subscriptionsEnabled && userSubscription && !initialCar && (
        <div className="px-6 pt-4">
          <div className="bg-emerald-50 border border-emerald-100 p-4 rounded-2xl flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-emerald-600 shadow-sm">
                <CarIcon size={20} />
              </div>
              <div>
                <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest">السيارات المتاحة هذا الشهر</p>
                <p className="text-sm font-black text-emerald-900">
                  {userSubscription.carsPostedThisMonth} / {userSubscription.limits.carsLimit === 9999 ? '∞' : userSubscription.limits.carsLimit}
                </p>
              </div>
            </div>
            {userSubscription.carsPostedThisMonth >= userSubscription.limits.carsLimit && (
              <span className="bg-red-500 text-white text-[8px] font-black px-2 py-1 rounded-full uppercase">وصلت للحد الأقصى</span>
            )}
          </div>
        </div>
      )}
      
      <form onSubmit={handleSubmit} className="p-6 space-y-6">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.carName}</label>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="الماركة (مثال: تويوتا)"
                required
                className="flex-1 bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                value={formData.make}
                onChange={e => setFormData({ ...formData, make: e.target.value })}
              />
              <input
                type="text"
                placeholder="الموديل (مثال: كورولا)"
                required
                className="flex-1 bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                value={formData.model}
                onChange={e => setFormData({ ...formData, model: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.price}</label>
              <input
                type="number"
                placeholder="0.00"
                required
                className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                value={formData.price}
                onChange={e => setFormData({ ...formData, price: e.target.value })}
              />
            </div>
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.year}</label>
              <input
                type="number"
                placeholder="2024"
                required
                className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                value={formData.year}
                onChange={e => setFormData({ ...formData, year: e.target.value as any })}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">نوع الوقود</label>
              <select
                className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5 appearance-none"
                value={formData.fuel_type}
                onChange={e => setFormData({ ...formData, fuel_type: e.target.value })}
                required
              >
                {/* An unusual stored value stays selectable, so editing never changes it. */}
                {[...new Set([...FUELS, formData.fuel_type])].map(f => <option key={f} value={f}>{optionLabel(f, t)}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.trans}</label>
              <select
                className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5 appearance-none"
                value={formData.transmission}
                onChange={e => setFormData({ ...formData, transmission: e.target.value })}
                required
              >
                {[...new Set([...GEARBOXES, formData.transmission])].map(g => <option key={g} value={g}>{optionLabel(g, t)}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.mileage}</label>
              <input
                type="number"
                placeholder="0"
                required={!initialCar} // optional in the app: editing its listings must not demand it
                className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                value={formData.mileage}
                onChange={e => setFormData({ ...formData, mileage: e.target.value })}
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.location}</label>
            <input
              type="text"
              placeholder="المدينة (مثال: القاهرة)"
              required={!initialCar}
              className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5"
              value={formData.location}
              onChange={e => setFormData({ ...formData, location: e.target.value })}
            />
          </div>

          <div>
            <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.carStatus}</label>
            <select
              className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5 appearance-none"
              value={formData.status}
              onChange={e => setFormData({ ...formData, status: e.target.value as any })}
            >
              <option value="available">{t.available}</option>
              <option value="reserved">{t.reserved}</option>
              <option value="sold">{t.sold}</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.description}</label>
            <textarea
              rows={4}
              className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/5 resize-none"
              value={formData.description}
              onChange={e => setFormData({ ...formData, description: e.target.value })}
            />
          </div>

          <div>
            <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">
              {t.uploadImage} ({images.length}/10)
            </label>
            <div className="flex gap-3 overflow-x-auto pb-4 px-1">
              {images.length < 10 && (
                <label className="flex-shrink-0 w-28 h-28 bg-gray-50 border-2 border-dashed border-gray-200 rounded-[24px] flex flex-col items-center justify-center cursor-pointer hover:bg-gray-100 transition-all hover:border-gray-300 group">
                  <Camera size={28} className="text-gray-400 mb-1 group-hover:scale-110 transition-transform" />
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{t.add}</span>
                  <input type="file" accept="image/*" multiple className="hidden" onChange={handleImageUpload} />
                </label>
              )}
              {images.map((img, i) => (
                <div key={i} className="flex-shrink-0 w-28 h-28 rounded-[24px] overflow-hidden border border-gray-100 relative group shadow-sm">
                  <img src={img} alt="" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => removeImage(i)}
                    className="absolute top-2 right-2 w-7 h-7 bg-black/60 backdrop-blur-md rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-500"
                  >
                    <ChevronLeft size={16} className="rotate-45" />
                  </button>
                  <div className="absolute bottom-2 left-2 bg-black/40 backdrop-blur-md px-2 py-0.5 rounded-lg text-[8px] font-bold text-white uppercase">
                    {i === 0 ? t.main : `#${i + 1}`}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {!initialCar && (
            <div>
              <label className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2 block">{t.uploadVideo}</label>
              <label className="w-full bg-gray-50 border border-gray-100 rounded-2xl py-4 px-6 text-sm font-medium text-gray-500 flex items-center gap-3 cursor-pointer">
                <Video className="text-gray-400 flex-shrink-0" size={20} />
                <span className="truncate">{video ? video.name : `${t.allowedFormats} (100 MB)`}</span>
                <input type="file" accept="video/mp4,video/quicktime" className="hidden" onChange={handleVideoPick} />
              </label>
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full bg-black text-white font-bold py-5 rounded-[32px] shadow-xl shadow-black/20 flex items-center justify-center gap-2 disabled:opacity-50"
        >
          {loading ? <Loader2 className="animate-spin" size={20} /> : t.submit}
        </button>
      </form>
    </div>
  );
};
