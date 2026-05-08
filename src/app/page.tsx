"use client";

import Script from "next/script";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type PanelView = "list" | "detail" | "filter";
type SearchMode = "name" | "recommend";
type RestaurantSortOption = "distance_asc" | "rating_desc" | "name_asc" | "name_desc";

type Restaurant = {
  id: number;
  name: string;
  category: string;
  mainMenu?: string;
  isHidden?: boolean;
  registeredBaseLabel?: string | null;
  baseDistanceKm?: number | null;
  rating: number;
  discount: string;
  distance: string;
  lat: number;
  lng: number;
};

/** 같은 좌표를(줌 기준) 한 지점으로 묶고 원형(spiderfy)으로 살짝 벌려 겹침을 줄입니다. */
function buildRestaurantOverlayLayout(restaurants: Restaurant[], bucketDecimals: number) {
  const bucketKey = (r: Restaurant) =>
    `${Number(r.lat).toFixed(bucketDecimals)}_${Number(r.lng).toFixed(bucketDecimals)}`;
  const buckets = new Map<string, Restaurant[]>();
  for (const r of restaurants) {
    const k = bucketKey(r);
    const existing = buckets.get(k);
    if (existing) {
      existing.push(r);
    } else {
      buckets.set(k, [r]);
    }
  }
  const layout = new Map<number, { lat: number; lng: number }>();
  buckets.forEach((group) => {
    group.sort((a, b) => a.id - b.id);
    const n = group.length;
    // 줌이 낮을수록(더 많이 뭉칠수록) 더 넓게 벌립니다.
    const ringBase = 0.00005 + Math.max(0, 5 - bucketDecimals) * 0.00002;
    const ringStep = 0.00002;
    const ringMax = 0.00035;
    group.forEach((r, i) => {
      let lat = r.lat;
      let lng = r.lng;
      if (n > 1) {
        const angle = (2 * Math.PI * i) / n;
        const latRad = (r.lat * Math.PI) / 180;
        const ring = ringBase + Math.min(ringStep * Math.max(0, n - 1), ringMax);
        lat = r.lat + ring * Math.sin(angle);
        lng = r.lng + (ring * Math.cos(angle)) / Math.cos(latRad);
      }
      layout.set(r.id, { lat, lng });
    });
  });
  return layout;
}

type RestaurantNote = {
  rating: number;
  discount: string;
  review: string;
};

type RestaurantReviewItem = {
  id: number;
  nickname: string;
  review: string;
  rating: number;
  createdAt: string;
  canEdit: boolean;
};

type RestaurantReviewState = {
  averageRating: number;
  discountInfoSummary: string;
  discountHistory: { id: number; discountInfo: string; createdAt: string; nickname: string }[];
  hasMoreDiscountHistory: boolean;
  reviews: RestaurantReviewItem[];
  page: number;
  totalPages: number;
  totalCount: number;
};

type AdminRequestItem = {
  id: number;
  username: string;
  nickname: string;
  category: "password_reset";
  status: "pending" | "done";
  createdAt: string;
};

type RecommendationResponse = {
  restaurants?: Array<{
    id: number;
    name: string;
    category: string;
    mainMenu?: string;
    rating?: number;
    lat: number;
    lng: number;
    baseDistanceKm?: number | null;
    distance?: string;
  }>;
  reasons?: string[];
  message?: string;
};

type StatsPeriod = "weekly" | "monthly";
type StatsRankRow = {
  rank: number;
  nickname: string;
  count: number;
};
type StatsResponse = {
  period: StatsPeriod;
  shift?: number;
  periodLabel?: string;
  registeredTop: StatsRankRow[];
  reviewTop: StatsRankRow[];
  message?: string;
};

declare global {
  interface Window {
    kakao?: any;
  }
}

const restaurants: Restaurant[] = [];
const PRIMARY_CATEGORIES = ["한식", "중식", "일식", "양식", "카페", "분식", "패스트푸드", "기타"] as const;
const RECOMMEND_THINKING_FRAMES = [
  "/ai-thinking/frame-1.png",
  "/ai-thinking/frame-2.png",
  "/ai-thinking/frame-3.png",
  "/ai-thinking/frame-4.png",
];

const LOGIN_REQUIRED_FOR_REGISTER_MESSAGE =
  "식당을 등록하실려면 로그인이 필요합니다.";

function isOtherCategory(value: string | null | undefined) {
  return (value ?? "").trim() === "기타";
}

function truncateRestaurantLabel(name: string, maxChars = 10) {
  const trimmed = name.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars)}...`;
}

function getRatingBadgePalette(rating: number) {
  if (rating >= 4.5) {
    return { background: "#166534", border: "rgba(134,239,172,0.9)", text: "#dcfce7" };
  }
  if (rating >= 4.0) {
    return { background: "#1d4ed8", border: "rgba(147,197,253,0.9)", text: "#dbeafe" };
  }
  if (rating >= 3.0) {
    return { background: "#c2410c", border: "rgba(253,186,116,0.9)", text: "#ffedd5" };
  }
  return { background: "#374151", border: "rgba(209,213,219,0.9)", text: "#f3f4f6" };
}

type BranchLocation = {
  id: number;
  label: string;
  address: string;
  lat: number | null;
  lng: number | null;
  markerType: "home" | "factory" | "office";
};

const DEFAULT_BRANCHES: BranchLocation[] = [
  {
    id: 1,
    label: "본사",
    address: "서울특별시 강남구 테헤란로 607",
    lat: 37.509576,
    lng: 127.065312,
    markerType: "home",
  },
  {
    id: 2,
    label: "안산사업소",
    address: "경기 안산시 단원구 시화벤처로 575",
    lat: 37.3344,
    lng: 126.7292,
    markerType: "factory",
  },
];

export default function Home() {
  type AuthUser = {
    username: string;
    nickname: string;
    roleCode: string;
    requirePasswordChange?: boolean;
  };

  const [loggedInUser, setLoggedInUser] = useState<AuthUser | null>(null);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoginLocked, setIsLoginLocked] = useState(false);
  const [isAdminRequestModalOpen, setIsAdminRequestModalOpen] = useState(false);
  const [adminRequestUsername, setAdminRequestUsername] = useState("");
  const [adminRequestNickname, setAdminRequestNickname] = useState("");
  const [adminRequestSubmitting, setAdminRequestSubmitting] = useState(false);
  const [adminRequestError, setAdminRequestError] = useState<string | null>(null);
  const [adminRequestSuccess, setAdminRequestSuccess] = useState<string | null>(null);
  const [isForcePasswordResetModalOpen, setIsForcePasswordResetModalOpen] = useState(false);
  const [forcePasswordCurrent, setForcePasswordCurrent] = useState("");
  const [forcePasswordNew, setForcePasswordNew] = useState("");
  const [forcePasswordConfirm, setForcePasswordConfirm] = useState("");
  const [forcePasswordLoading, setForcePasswordLoading] = useState(false);
  const [forcePasswordError, setForcePasswordError] = useState<string | null>(null);
  const [forcePasswordSuccess, setForcePasswordSuccess] = useState<string | null>(null);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState(false);
  const [statsPeriod, setStatsPeriod] = useState<StatsPeriod>("weekly");
  const [statsShift, setStatsShift] = useState(0);
  const [statsPeriodLabel, setStatsPeriodLabel] = useState("");
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [statsData, setStatsData] = useState<{ registeredTop: StatsRankRow[]; reviewTop: StatsRankRow[] } | null>(
    null,
  );
  const [isAdminRequestListModalOpen, setIsAdminRequestListModalOpen] = useState(false);
  const [adminRequests, setAdminRequests] = useState<AdminRequestItem[]>([]);
  const [adminRequestListLoading, setAdminRequestListLoading] = useState(false);
  const [adminRequestListError, setAdminRequestListError] = useState<string | null>(null);
  const [adminRequestProcessingId, setAdminRequestProcessingId] = useState<number | null>(null);
  const [isSignupModalOpen, setIsSignupModalOpen] = useState(false);
  const [signupUsername, setSignupUsername] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [signupPasswordConfirm, setSignupPasswordConfirm] = useState("");
  const [signupNickname, setSignupNickname] = useState("");
  const [signupInviteKey, setSignupInviteKey] = useState("");
  const [signupLoading, setSignupLoading] = useState(false);
  const [nicknameLoading, setNicknameLoading] = useState(false);
  const [nicknameSuggestions, setNicknameSuggestions] = useState<string[]>([]);
  const [signupMessage, setSignupMessage] = useState<string | null>(null);
  const [signupError, setSignupError] = useState<string | null>(null);
  const [baseLocations, setBaseLocations] = useState<BranchLocation[]>(DEFAULT_BRANCHES);
  const [selectedBase, setSelectedBase] = useState<string>("본사");
  const [currentBaseCoord, setCurrentBaseCoord] = useState({
    lat: DEFAULT_BRANCHES[0].lat ?? 37.509576,
    lng: DEFAULT_BRANCHES[0].lng ?? 127.065312,
  });
  const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
  const [newBranchLabel, setNewBranchLabel] = useState("");
  const [newBranchAddress, setNewBranchAddress] = useState("");
  const [branchSaving, setBranchSaving] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [panelView, setPanelView] = useState<PanelView>("list");
  const [selectedId, setSelectedId] = useState<number>(restaurants[0]?.id ?? -1);
  const selectedIdRef = useRef<number>(restaurants[0]?.id ?? -1);
  const [searchInput, setSearchInput] = useState("");
  const [searchMode, setSearchMode] = useState<SearchMode>("name");
  const [restaurantSortOption, setRestaurantSortOption] = useState<RestaurantSortOption>("rating_desc");
  const [selectedCategoryFilters, setSelectedCategoryFilters] = useState<string[]>([]);
  const [isCategoryFilterExpanded, setIsCategoryFilterExpanded] = useState(true);
  const [appliedQuery, setAppliedQuery] = useState("");
  const [recommendReasonLines, setRecommendReasonLines] = useState<string[]>([]);
  const [isRecommendLoading, setIsRecommendLoading] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [isMobileReviewComposerOpen, setIsMobileReviewComposerOpen] = useState(false);
  const [isMobileIntroOpen, setIsMobileIntroOpen] = useState(false);
  const [isMobileListCollapsed, setIsMobileListCollapsed] = useState(false);
  const [recommendThinkingFrameIndex, setRecommendThinkingFrameIndex] = useState(0);
  const [baseRestaurants, setBaseRestaurants] = useState<Restaurant[]>(restaurants);
  const [restaurantResults, setRestaurantResults] = useState<Restaurant[]>(restaurants);
  const [visibleRestaurantResults, setVisibleRestaurantResults] = useState<Restaurant[]>(restaurants);
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [isDesktopCreateOpen, setIsDesktopCreateOpen] = useState(false);
  const [isRestaurantEditModalOpen, setIsRestaurantEditModalOpen] = useState(false);
  const [editCategoryInput, setEditCategoryInput] = useState("한식");
  const [editCategoryCustomInput, setEditCategoryCustomInput] = useState("");
  const [editMainMenuInput, setEditMainMenuInput] = useState("");
  const [editRestaurantLoading, setEditRestaurantLoading] = useState(false);
  const [editRestaurantError, setEditRestaurantError] = useState<string | null>(null);
  const [createName, setCreateName] = useState("");
  const [createCategory, setCreateCategory] = useState("한식");
  const [createCategoryCustom, setCreateCategoryCustom] = useState("");
  const [createMainMenu, setCreateMainMenu] = useState("");
  const [searchCategoryInput, setSearchCategoryInput] = useState("기타");
  const [searchCategoryCustomInput, setSearchCategoryCustomInput] = useState("");
  const [searchMainMenuInput, setSearchMainMenuInput] = useState("");
  const [createRating, setCreateRating] = useState("4.0");
  const [createDiscount, setCreateDiscount] = useState("");
  const [createReview, setCreateReview] = useState("");
  const [createFormError, setCreateFormError] = useState<string | null>(null);
  const [restaurantNotes, setRestaurantNotes] = useState<Record<string, RestaurantNote>>(
    {},
  );
  const [restaurantReviewState, setRestaurantReviewState] = useState<RestaurantReviewState | null>(null);
  const [restaurantReviewLoading, setRestaurantReviewLoading] = useState(false);
  const [restaurantReviewError, setRestaurantReviewError] = useState<string | null>(null);
  const [isDiscountHistoryOpen, setIsDiscountHistoryOpen] = useState(false);
  const [isMainMenuExpanded, setIsMainMenuExpanded] = useState(false);
  const [editingReviewId, setEditingReviewId] = useState<number | null>(null);
  const [ratingInput, setRatingInput] = useState("1");
  const [discountInput, setDiscountInput] = useState("");
  const [reviewInput, setReviewInput] = useState("");
  const [mapError, setMapError] = useState<string | null>(null);
  const [isLoginRequiredDialogOpen, setIsLoginRequiredDialogOpen] = useState(false);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const restaurantResultsRef = useRef<Restaurant[]>(restaurants);
  const markerRefs = useRef<any[]>([]);
  const homeMarkerRef = useRef<any>(null);
  const placesRef = useRef<any>(null);
  const geocoderRef = useRef<any>(null);
  const pendingMarkerRef = useRef<any>(null);
  const pendingPositionRef = useRef<{ lat: number; lng: number } | null>(null);
  const isRegisterModeRef = useRef(false);
  const shouldPanToSelectedRef = useRef(false);
  const loggedInUserRef = useRef<{ username: string; nickname: string; roleCode: string } | null>(
    null,
  );

  const normalizeRoleCode = useCallback((roleCode: string | undefined | null) => {
    return (roleCode ?? "").trim().toLowerCase();
  }, []);

  const selectedRestaurant = useMemo(
    () => restaurantResults.find((restaurant) => restaurant.id === selectedId),
    [restaurantResults, selectedId],
  );
  const isRegisteredRestaurant = selectedRestaurant?.distance === "등록 식당";
  const accountRoleBadge = useMemo(() => {
    if (!loggedInUser) {
      return null;
    }
    const roleCode = normalizeRoleCode(loggedInUser.roleCode);
    if (roleCode === "admin") {
      return { label: "A", title: "Admin" };
    }
    if (roleCode === "junior_board") {
      return { label: "J", title: "Junior Board" };
    }
    return null;
  }, [loggedInUser, normalizeRoleCode]);
  const isAdmin = normalizeRoleCode(loggedInUser?.roleCode) === "admin";
  const getRankCrown = useCallback((rank: number) => {
    if (rank === 1) return <span className="text-amber-300">👑</span>;
    if (rank === 2) return <span className="text-slate-300">👑</span>;
    if (rank === 3) return <span className="text-orange-400">👑</span>;
    return null;
  }, []);
  const selectedMainMenus = useMemo(
    () =>
      (selectedRestaurant?.mainMenu ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    [selectedRestaurant?.mainMenu],
  );
  const visibleRegisteredRestaurants = useMemo(
    () => visibleRestaurantResults.filter((restaurant) => restaurant.distance === "등록 식당"),
    [visibleRestaurantResults],
  );
  const visibleKakaoRestaurants = useMemo(
    () => visibleRestaurantResults.filter((restaurant) => restaurant.distance !== "등록 식당"),
    [visibleRestaurantResults],
  );
  const visibleCategoryOptions = useMemo(() => {
    const categories = Array.from(
      new Set(
        visibleRestaurantResults
          .map((restaurant) => (restaurant.category ?? "").trim())
          .filter(Boolean),
      ),
    );
    const primaryOrdered = PRIMARY_CATEGORIES.filter((item) => categories.includes(item));
    const others = categories
      .filter((item) => !PRIMARY_CATEGORIES.includes(item as (typeof PRIMARY_CATEGORIES)[number]))
      .sort((a, b) => a.localeCompare(b, "ko"));
    return [...primaryOrdered, ...others];
  }, [visibleRestaurantResults]);

  const applyCategoryFilters = useCallback(
    (list: Restaurant[]) => {
      if (selectedCategoryFilters.length === 0) {
        return list;
      }
      return list.filter((restaurant) => selectedCategoryFilters.includes((restaurant.category ?? "").trim()));
    },
    [selectedCategoryFilters],
  );

  const parseRestaurantDistanceKm = useCallback((restaurant: Restaurant) => {
    if (restaurant.baseDistanceKm !== null && restaurant.baseDistanceKm !== undefined) {
      return Number(restaurant.baseDistanceKm);
    }
    const raw = restaurant.distance?.trim() ?? "";
    const meterMatch = raw.match(/^([\d.]+)\s*m$/i);
    if (meterMatch) {
      return Number(meterMatch[1]) / 1000;
    }
    const kmMatch = raw.match(/^([\d.]+)\s*km$/i);
    if (kmMatch) {
      return Number(kmMatch[1]);
    }
    return Number.POSITIVE_INFINITY;
  }, []);
  const getPrimaryMainMenu = useCallback((restaurant: Restaurant) => {
    const first = (restaurant.mainMenu ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)[0];
    return first ?? "메뉴 미등록";
  }, []);
  const getStraightDistanceLabel = useCallback(
    (restaurant: Restaurant) => {
      const km = parseRestaurantDistanceKm(restaurant);
      if (!Number.isFinite(km)) {
        return "거리 미등록";
      }
      return `${km.toFixed(2)}km`;
    },
    [parseRestaurantDistanceKm],
  );

  const sortRestaurants = useCallback(
    (list: Restaurant[]) => {
      const copied = [...list];
      copied.sort((a, b) => {
        if (restaurantSortOption === "distance_asc") {
          const byDistance = parseRestaurantDistanceKm(a) - parseRestaurantDistanceKm(b);
          if (Number.isFinite(byDistance) && byDistance !== 0) {
            return byDistance;
          }
          return a.name.localeCompare(b.name, "ko");
        }
        if (restaurantSortOption === "rating_desc") {
          const byRating = (Number(b.rating) || 0) - (Number(a.rating) || 0);
          if (byRating !== 0) {
            return byRating;
          }
          return a.name.localeCompare(b.name, "ko");
        }
        if (restaurantSortOption === "name_desc") {
          return b.name.localeCompare(a.name, "ko");
        }
        return a.name.localeCompare(b.name, "ko");
      });
      return copied;
    },
    [parseRestaurantDistanceKm, restaurantSortOption],
  );

  const sortedVisibleRegisteredRestaurants = useMemo(
    () => sortRestaurants(applyCategoryFilters(visibleRegisteredRestaurants)),
    [applyCategoryFilters, sortRestaurants, visibleRegisteredRestaurants],
  );
  const sortedVisibleKakaoRestaurants = useMemo(
    () => sortRestaurants(applyCategoryFilters(visibleKakaoRestaurants)),
    [applyCategoryFilters, sortRestaurants, visibleKakaoRestaurants],
  );

  const getRestaurantKey = useCallback(
    (restaurant: Restaurant) => `${restaurant.name}_${restaurant.lat}_${restaurant.lng}`,
    [],
  );

  const getDisplayInfo = useCallback(
    (restaurant: Restaurant) => {
      const note = restaurantNotes[getRestaurantKey(restaurant)];
      return {
        rating: note?.rating ?? restaurant.rating,
        discount: note?.discount || restaurant.discount,
        review: note?.review ?? "",
      };
    },
    [getRestaurantKey, restaurantNotes],
  );

  const renderAverageStars = useCallback((rating: number) => {
    const safeRating = Math.max(0, Math.min(5, Number(rating) || 0));
    const fillPercent = (safeRating / 5) * 100;
    return (
      <span className="relative inline-block align-middle text-slate-600 leading-none">
        <span>★★★★★</span>
        <span
          className="absolute left-0 top-0 overflow-hidden text-amber-300"
          style={{ width: `${fillPercent}%` }}
        >
          ★★★★★
        </span>
      </span>
    );
  }, []);

  const renderRestaurantMarkers = useCallback((list: Restaurant[]) => {
    if (!window.kakao?.maps || !mapRef.current) {
      return;
    }

    markerRefs.current.forEach((marker) => marker.setMap(null));
    markerRefs.current = [];

    const level = mapRef.current.getLevel?.() ?? 5;
    // 줌 아웃일수록 더 낮은 정밀도(더 뭉치기)로 버킷을 나눕니다.
    const bucketDecimals = level >= 8 ? 5 : level >= 6 ? 4 : level >= 4 ? 3 : 2;
    const bucketKey = (r: Restaurant) =>
      `${Number(r.lat).toFixed(bucketDecimals)}_${Number(r.lng).toFixed(bucketDecimals)}`;

    const bucketSizeByKey = new Map<string, number>();
    list.forEach((r) => {
      const k = bucketKey(r);
      bucketSizeByKey.set(k, (bucketSizeByKey.get(k) ?? 0) + 1);
    });

    const overlayLayout = buildRestaurantOverlayLayout(list, bucketDecimals);

    list.forEach((restaurant, listIndex) => {
      const adjusted = overlayLayout.get(restaurant.id);
      const markerLat = adjusted?.lat ?? restaurant.lat;
      const markerLng = adjusted?.lng ?? restaurant.lng;
      const info = getDisplayInfo(restaurant);
      const ratingValue = Number(info.rating) || 0;
      const ratingText = ratingValue.toFixed(1);
      const isSelected = selectedIdRef.current === restaurant.id;
      const groupSize = bucketSizeByKey.get(bucketKey(restaurant)) ?? 1;
      const isClustered = groupSize > 1;
      const ratingPalette = getRatingBadgePalette(ratingValue);
      const content = document.createElement("button");
      content.type = "button";
      content.style.position = "relative";
      content.style.display = "inline-flex";
      content.style.alignItems = "center";
      content.style.justifyContent = "flex-start";
      content.style.maxWidth = isClustered ? "160px" : "180px";
      content.style.minWidth = isClustered ? "120px" : "132px";
      content.style.padding = isClustered ? "6px 28px 6px 10px" : "7px 30px 7px 12px";
      content.style.borderRadius = "8px";
      content.style.border = "none";
      content.style.background = isSelected ? "rgba(249,115,22,0.92)" : "rgba(15,23,42,0.92)";
      content.style.color = "#ffffff";
      content.style.fontSize = isClustered ? "11px" : "12px";
      content.style.fontWeight = "700";
      content.style.boxShadow = isClustered
        ? "0 6px 14px rgba(2,6,23,0.35)"
        : "0 8px 18px rgba(2,6,23,0.4)";
      content.style.cursor = "pointer";
      content.style.overflow = "visible";

      const nameSpan = document.createElement("span");
      nameSpan.textContent = truncateRestaurantLabel(restaurant.name, 10);
      nameSpan.style.display = "block";
      nameSpan.style.maxWidth = "100%";
      nameSpan.style.whiteSpace = "nowrap";
      nameSpan.style.overflow = "hidden";
      nameSpan.style.textOverflow = "ellipsis";

      const ratingBadge = document.createElement("span");
      ratingBadge.textContent = ratingText;
      ratingBadge.style.position = "absolute";
      ratingBadge.style.right = "-10px";
      ratingBadge.style.top = "50%";
      ratingBadge.style.transform = "translateY(-50%)";
      ratingBadge.style.display = "inline-flex";
      ratingBadge.style.alignItems = "center";
      ratingBadge.style.justifyContent = "center";
      ratingBadge.style.width = isClustered ? "26px" : "28px";
      ratingBadge.style.height = isClustered ? "26px" : "28px";
      ratingBadge.style.borderRadius = "9999px";
      ratingBadge.style.background = isSelected ? "#1f2937" : ratingPalette.background;
      ratingBadge.style.border = "none";
      ratingBadge.style.boxShadow = "0 4px 10px rgba(2,6,23,0.35)";
      ratingBadge.style.fontSize = "11px";
      ratingBadge.style.fontWeight = "800";
      ratingBadge.style.lineHeight = "1";
      ratingBadge.style.color = isSelected ? "#facc15" : ratingPalette.text;

      content.appendChild(nameSpan);
      content.appendChild(ratingBadge);
      content.setAttribute("aria-label", `${restaurant.name} 평점 ${ratingText}`);
      // 마커 클릭이 지도 클릭으로 버블링되어 등록 안내가 뜨는 것을 방지
      content.addEventListener("click", (event) => event.stopPropagation());
      content.addEventListener("mousedown", (event) => event.stopPropagation());
      content.addEventListener("touchstart", (event) => event.stopPropagation());
      content.onclick = () => {
        shouldPanToSelectedRef.current = true;
        setSelectedId(restaurant.id);
        setPanelView("detail");
      };

      const marker = new window.kakao.maps.CustomOverlay({
        map: mapRef.current,
        position: new window.kakao.maps.LatLng(markerLat, markerLng),
        content,
        yAnchor: 1.1,
        zIndex: isSelected ? 10_000 : 100 + listIndex,
      });

      markerRefs.current.push(marker);
    });
  }, [getDisplayInfo]);

  const syncVisibleRestaurants = useCallback((source?: Restaurant[]) => {
      const target = source ?? restaurantResultsRef.current;
      if (!window.kakao?.maps || !mapRef.current) {
        setVisibleRestaurantResults(target);
        return;
      }

      const bounds = mapRef.current.getBounds?.();
      if (!bounds) {
        setVisibleRestaurantResults(target);
        return;
      }

      const filtered = target.filter((restaurant) =>
        bounds.contain(new window.kakao.maps.LatLng(restaurant.lat, restaurant.lng)),
      );
      setVisibleRestaurantResults(filtered);
    }, []);

  const createBaseMarkerImage = useCallback((type: "home" | "factory" | "office") => {
    if (!window.kakao?.maps) {
      return null;
    }
    const svg =
      type === "factory"
        ? encodeURIComponent(`
          <svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="none">
            <path d="M3 21V10.5L9 13V10.5L15 13V6H21V21H3Z" fill="#2563EB" stroke="#FFFFFF" stroke-width="1.5" />
            <path d="M16 6V3.8H18.5V6" stroke="#FFFFFF" stroke-width="1.5" />
          </svg>
        `)
        : type === "home"
          ? encodeURIComponent(`
          <svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="none">
            <path d="M4 21V6H14V9H20V21H4Z" fill="#EC4899" stroke="#FFFFFF" stroke-width="1.5" />
            <rect x="7" y="9" width="2" height="2" fill="#FFFFFF" />
            <rect x="10" y="9" width="2" height="2" fill="#FFFFFF" />
            <rect x="7" y="12" width="2" height="2" fill="#FFFFFF" />
            <rect x="10" y="12" width="2" height="2" fill="#FFFFFF" />
            <rect x="7" y="15" width="2" height="2" fill="#FFFFFF" />
            <rect x="10" y="15" width="2" height="2" fill="#FFFFFF" />
            <rect x="15" y="12" width="2" height="2" fill="#FFFFFF" />
            <rect x="15" y="15" width="2" height="2" fill="#FFFFFF" />
          </svg>
        `)
          : encodeURIComponent(`
          <svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="none">
            <path d="M4 21V5.5C4 4.67 4.67 4 5.5 4H13.5C14.33 4 15 4.67 15 5.5V9H18.5C19.33 9 20 9.67 20 10.5V21H4Z" fill="#14B8A6" stroke="#FFFFFF" stroke-width="1.5"/>
            <rect x="7" y="7" width="2" height="2" fill="#FFFFFF" />
            <rect x="10" y="7" width="2" height="2" fill="#FFFFFF" />
            <rect x="7" y="10" width="2" height="2" fill="#FFFFFF" />
            <rect x="10" y="10" width="2" height="2" fill="#FFFFFF" />
            <rect x="7" y="13" width="2" height="2" fill="#FFFFFF" />
            <rect x="10" y="13" width="2" height="2" fill="#FFFFFF" />
            <rect x="16" y="12" width="2" height="2" fill="#FFFFFF" />
            <rect x="16" y="15" width="2" height="2" fill="#FFFFFF" />
          </svg>
        `);

    return new window.kakao.maps.MarkerImage(
      `data:image/svg+xml;charset=UTF-8,${svg}`,
      new window.kakao.maps.Size(34, 34),
      {
        offset: new window.kakao.maps.Point(17, 30),
      },
    );
  }, []);

  const moveToBaseLocation = useCallback(
    (baseLabel: string) => {
      const base = baseLocations.find((item) => item.label === baseLabel);
      if (!base) {
        return;
      }
      if (!window.kakao?.maps || !mapRef.current || !homeMarkerRef.current) {
        return;
      }

      const applyPosition = (lat: number, lng: number) => {
        const resolved = new window.kakao.maps.LatLng(lat, lng);
        const image = createBaseMarkerImage(base.markerType);
        setCurrentBaseCoord({ lat, lng });
        mapRef.current.setCenter(resolved);
        homeMarkerRef.current.setPosition(resolved);
        homeMarkerRef.current.setTitle(base.address);
        if (image) {
          homeMarkerRef.current.setImage(image);
        }
      };

      if (geocoderRef.current) {
        geocoderRef.current.addressSearch(base.address, (result: any[], status: string) => {
          if (status === window.kakao.maps.services.Status.OK && result[0]) {
            applyPosition(Number(result[0].y), Number(result[0].x));
          } else if (base.lat !== null && base.lng !== null) {
            applyPosition(base.lat, base.lng);
          } else {
            setMapError(`${base.label} 좌표 변환에 실패했습니다. 주소를 확인해주세요.`);
          }
        });
      } else if (base.lat !== null && base.lng !== null) {
        applyPosition(base.lat, base.lng);
      } else {
        setMapError(`${base.label} 좌표 변환에 실패했습니다. 주소를 확인해주세요.`);
      }
    },
    [baseLocations, createBaseMarkerImage],
  );

  const initializeKakaoMap = useCallback(() => {
    if (!window.kakao?.maps) {
      return;
    }

    const container = mapContainerRef.current;
    if (!container) {
      return;
    }

    try {
      window.kakao.maps.load(() => {
        const fallbackCenter = new window.kakao.maps.LatLng(
          DEFAULT_BRANCHES[0].lat ?? 37.509576,
          DEFAULT_BRANCHES[0].lng ?? 127.065312,
        );
        mapRef.current = new window.kakao.maps.Map(container, {
          center: fallbackCenter,
          level: 5,
        });
        if (window.kakao.maps.services) {
          placesRef.current = new window.kakao.maps.services.Places(mapRef.current);
          geocoderRef.current = new window.kakao.maps.services.Geocoder();
        }
        window.kakao.maps.event.addListener(mapRef.current, "click", (mouseEvent: any) => {
          const latlng = mouseEvent.latLng;
          if (!loggedInUserRef.current) {
            setIsLoginRequiredDialogOpen(true);
            return;
          }
          const isMobile = window.matchMedia("(max-width: 767px)").matches;
          if (isMobile && !isRegisterModeRef.current) {
            return;
          }
          openCreateFormAt(latlng.getLat(), latlng.getLng());
        });
        window.kakao.maps.event.addListener(mapRef.current, "idle", () => {
          syncVisibleRestaurants();
        });

        const homeImage = createBaseMarkerImage(DEFAULT_BRANCHES[0].markerType);

        homeMarkerRef.current = new window.kakao.maps.Marker({
          map: mapRef.current,
          position: fallbackCenter,
          image: homeImage ?? undefined,
          title: DEFAULT_BRANCHES[0].address,
        });
        moveToBaseLocation(selectedBase);

        renderRestaurantMarkers(restaurantResults);
        syncVisibleRestaurants(restaurantResults);
      });
    } catch {
      setMapError("카카오맵 초기화에 실패했습니다. 키와 도메인 설정을 확인해주세요.");
    }
  }, [
    createBaseMarkerImage,
    loggedInUser,
    moveToBaseLocation,
    openCreateFormAt,
    renderRestaurantMarkers,
    restaurantResults,
    selectedBase,
    syncVisibleRestaurants,
  ]);

  useEffect(() => {
    if (!restaurantResults.some((restaurant) => restaurant.id === selectedId)) {
      setSelectedId(restaurantResults[0]?.id ?? -1);
    }
  }, [restaurantResults, selectedId]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    restaurantResultsRef.current = restaurantResults;
  }, [restaurantResults]);

  useEffect(() => {
    loggedInUserRef.current = loggedInUser;
  }, [loggedInUser]);

  useEffect(() => {
    renderRestaurantMarkers(restaurantResults);
  }, [restaurantResults, renderRestaurantMarkers, selectedId]);

  useEffect(() => {
    syncVisibleRestaurants(restaurantResults);
  }, [restaurantResults, syncVisibleRestaurants]);

  useEffect(() => {
    if (!selectedRestaurant || !window.kakao?.maps || !mapRef.current) {
      return;
    }
    if (!shouldPanToSelectedRef.current) {
      return;
    }
    mapRef.current.panTo(
      new window.kakao.maps.LatLng(selectedRestaurant.lat, selectedRestaurant.lng),
    );
    shouldPanToSelectedRef.current = false;
  }, [selectedRestaurant]);

  useEffect(() => {
    if (!selectedRestaurant) {
      setRatingInput("1");
      setDiscountInput("");
      setReviewInput("");
      return;
    }

    if (isRegisteredRestaurant) {
      setRatingInput("1");
      setDiscountInput("");
      setReviewInput("");
      return;
    }

    const info = getDisplayInfo(selectedRestaurant);
    setRatingInput("1");
    setDiscountInput(info.discount === "할인 정보 없음" ? "" : info.discount);
    setReviewInput(info.review);
    const matchedCategory = PRIMARY_CATEGORIES.find(
      (category) => category !== "기타" && category === selectedRestaurant.category,
    );
    setSearchCategoryInput(matchedCategory ?? "기타");
    setSearchCategoryCustomInput(matchedCategory ? "" : selectedRestaurant.category || "");
    setSearchMainMenuInput("");
  }, [getDisplayInfo, isRegisteredRestaurant, selectedRestaurant]);

  useEffect(() => {
    setIsMainMenuExpanded(false);
  }, [selectedRestaurant?.id]);

  useEffect(() => {
    isRegisterModeRef.current = isRegisterMode;
  }, [isRegisterMode]);

  useEffect(() => {
    if (mapRef.current && homeMarkerRef.current) {
      moveToBaseLocation(selectedBase);
    }
  }, [moveToBaseLocation, selectedBase]);

  function openCreateFormAt(lat: number, lng: number) {
    if (!loggedInUserRef.current) {
      setIsLoginRequiredDialogOpen(true);
      return;
    }

    pendingPositionRef.current = { lat, lng };
    setCreateName("");
    setCreateCategory("한식");
    setCreateCategoryCustom("");
    setCreateMainMenu("");
    setCreateRating("4.0");
    setCreateDiscount("");
    setCreateReview("");
    setCreateFormError(null);
    setMapError(null);

    if (window.kakao?.maps && mapRef.current) {
      if (!pendingMarkerRef.current) {
        pendingMarkerRef.current = new window.kakao.maps.Marker({
          map: mapRef.current,
          position: new window.kakao.maps.LatLng(lat, lng),
        });
      } else {
        pendingMarkerRef.current.setMap(mapRef.current);
        pendingMarkerRef.current.setPosition(new window.kakao.maps.LatLng(lat, lng));
      }
    }

    const isMobile = window.matchMedia("(max-width: 767px)").matches;
    if (isMobile) {
      setPanelView("filter");
    } else {
      setIsDesktopCreateOpen(true);
    }
  }

  function closeCreateForm() {
    setIsDesktopCreateOpen(false);
    setCreateFormError(null);
    if (pendingMarkerRef.current) {
      pendingMarkerRef.current.setMap(null);
    }
    pendingPositionRef.current = null;
  }

  const saveRestaurantFromPending = useCallback(async () => {
    const pos = pendingPositionRef.current;
    if (!loggedInUser) {
      setCreateFormError("로그인 후 식당 등록이 가능합니다.");
      return;
    }

    const resolvedCreateCategory =
      isOtherCategory(createCategory) ? createCategoryCustom.trim() : createCategory.trim();
    if (!pos || !createName.trim() || !resolvedCreateCategory || !createMainMenu.trim()) {
      setCreateFormError("식당명, 구분, 주요메뉴를 입력해주세요.");
      return;
    }
    if (!createReview.trim()) {
      setCreateFormError("한줄평을 입력해주세요.");
      return;
    }

    setCreateFormError(null);
    const rating = Math.max(0, Math.min(5, Number(createRating) || 0));
    try {
      const response = await fetch("/api/restaurants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName.trim(),
          latitude: pos.lat,
          longitude: pos.lng,
          baseLabel: selectedBase,
          category: resolvedCreateCategory,
          mainMenu: createMainMenu.trim(),
          rating,
          oneLineReview: createReview.trim(),
          discountInfo: createDiscount.trim(),
        }),
      });

      const data = (await response.json()) as {
        message?: string;
        restaurant?: Restaurant;
      };
      if (!response.ok || !data.restaurant) {
        if (response.status === 409) {
          window.alert(data.message ?? "이미 등록된 식당입니다.");
        }
        throw new Error(data.message ?? "식당 등록에 실패했습니다.");
      }

      const created = {
        ...data.restaurant,
        distance: "등록 식당",
      };

      setBaseRestaurants((prev) => [created, ...prev]);
      setRestaurantResults((prev) => {
        if (!appliedQuery.trim()) {
          return [created, ...prev];
        }
        if (created.name.toLowerCase().includes(appliedQuery.trim().toLowerCase())) {
          return [created, ...prev];
        }
        return prev;
      });
      setSelectedId(created.id);
      setPanelView("detail");

      const key = `${created.name}_${created.lat}_${created.lng}`;
      setRestaurantNotes((previous) => ({
        ...previous,
        [key]: {
          rating,
          discount: createDiscount.trim() || "할인 정보 없음",
          review: createReview.trim(),
        },
      }));

      closeCreateForm();
      setMapError(data.message ?? "식당 정보가 등록되었습니다.");
    } catch (error) {
      setCreateFormError(error instanceof Error ? error.message : "식당 등록 중 오류가 발생했습니다.");
    }
  }, [
    appliedQuery,
    closeCreateForm,
    createCategory,
    createCategoryCustom,
    createDiscount,
    createMainMenu,
    createName,
    createRating,
    createReview,
    loggedInUser,
    selectedBase,
  ]);

  const handleSearchResultSelectForRegister = useCallback(
    (restaurant: Restaurant) => {
      shouldPanToSelectedRef.current = true;
      setSelectedId(restaurant.id);
      setPanelView("detail");
    },
    [],
  );

  const handleSearchSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = searchInput.trim();
    setIsMobileSearchOpen(false);
    if (searchMode === "recommend") {
      if (!query) {
        setMapError("추천 검색 문장을 입력해주세요.");
        return;
      }
      setIsRecommendLoading(true);
      try {
        const response = await fetch("/api/restaurants/recommend", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query,
            limit: 5,
            baseLat: currentBaseCoord.lat,
            baseLng: currentBaseCoord.lng,
            baseLabel: selectedBase,
          }),
        });
        const data = (await response.json()) as RecommendationResponse;
        if (!response.ok) {
          throw new Error(data.message ?? "추천 검색에 실패했습니다.");
        }
        const recommended = (data.restaurants ?? []).map((item) => {
          const matched = baseRestaurants.find((base) => base.id === item.id);
          return {
            ...(matched ?? {
              id: item.id,
              name: item.name,
              category: item.category,
              mainMenu: item.mainMenu ?? "",
              rating: Number(item.rating) || 0,
              discount: "할인정보 없음",
              lat: item.lat,
              lng: item.lng,
              isHidden: false,
              registeredBaseLabel: null,
              baseDistanceKm: item.baseDistanceKm ?? null,
            }),
            distance:
              item.distance ??
              (item.baseDistanceKm !== null && item.baseDistanceKm !== undefined
                ? `${item.baseDistanceKm.toFixed(1)}km`
                : "거리 정보 없음"),
          } as Restaurant;
        });
        setAppliedQuery(query);
        setPanelView("list");
        setRestaurantResults(recommended);
        setRecommendReasonLines((data.reasons ?? []).slice(0, 3));
        setMapError(null);
      } catch (error) {
        setMapError(error instanceof Error ? error.message : "추천 검색에 실패했습니다.");
      } finally {
        setIsRecommendLoading(false);
      }
      return;
    }

    setIsRecommendLoading(false);
    setAppliedQuery(query);
    setRecommendReasonLines([]);
    setPanelView("list");

    if (!query) {
      setMapError(null);
      setRestaurantResults(baseRestaurants);
      if (mapRef.current && window.kakao?.maps) {
        mapRef.current.panTo(
          new window.kakao.maps.LatLng(currentBaseCoord.lat, currentBaseCoord.lng),
        );
      }
      return;
    }

    if (!placesRef.current || !window.kakao?.maps?.services) {
      setMapError("장소 검색 서비스를 사용할 수 없습니다. SDK 설정을 확인해주세요.");
      return;
    }

    placesRef.current.keywordSearch(
      query,
      (data: any[], status: string) => {
        const okStatus = window.kakao.maps.services.Status.OK;
        const zeroStatus = window.kakao.maps.services.Status.ZERO_RESULT;

        if (status === okStatus) {
          setMapError(null);

          const normalizedQuery = query.toLowerCase();
          const registeredMatches = baseRestaurants.filter((restaurant) =>
            restaurant.name.toLowerCase().includes(normalizedQuery),
          );

          const nextResults: Restaurant[] = data.map((item, index) => ({
            id: -(index + 1),
            name: item.place_name,
            category:
              item.category_group_name ||
              item.category_name?.split(">").pop()?.trim() ||
              "기타",
            rating: 0,
            discount: "할인 정보 없음",
            distance: item.distance ? `${item.distance}m` : "거리 정보 없음",
            lat: Number(item.y),
            lng: Number(item.x),
          }));
          const normalizeName = (value: string) => value.toLowerCase().replace(/\s+/g, "");
          const kakaoOnlyResults = nextResults.filter(
            (kakaoRestaurant) =>
              !registeredMatches.some(
                (registeredRestaurant) =>
                  normalizeName(registeredRestaurant.name) === normalizeName(kakaoRestaurant.name) &&
                  Math.abs(registeredRestaurant.lat - kakaoRestaurant.lat) < 0.0002 &&
                  Math.abs(registeredRestaurant.lng - kakaoRestaurant.lng) < 0.0002,
              ),
          );
          const combinedResults = [...registeredMatches, ...kakaoOnlyResults];

          setRestaurantResults(combinedResults);
          setSelectedId(combinedResults[0]?.id ?? -1);

          if (mapRef.current) {
            const bounds = new window.kakao.maps.LatLngBounds();
            combinedResults.forEach((restaurant) => {
              bounds.extend(new window.kakao.maps.LatLng(restaurant.lat, restaurant.lng));
            });
            if (combinedResults.length > 0) {
              mapRef.current.setBounds(bounds);
            }
          }
          return;
        }

        if (status === zeroStatus) {
          setRestaurantResults([]);
          setSelectedId(-1);
          setMapError("검색 결과가 없습니다.");
          return;
        }

        setMapError("카카오 장소 검색 중 오류가 발생했습니다.");
      },
      {
        location: new window.kakao.maps.LatLng(currentBaseCoord.lat, currentBaseCoord.lng),
        radius: 7000,
      },
    );
  };

  const handleSaveNote = async () => {
    if (!selectedRestaurant) {
      return;
    }
    if (!loggedInUser) {
      setMapError("로그인 후 저장 가능합니다.");
      return;
    }

    if (selectedRestaurant.distance === "등록 식당") {
      const key = getRestaurantKey(selectedRestaurant);
      const nextRating = Math.round(Math.max(0, Math.min(5, Number(ratingInput) || 0)));
      setRestaurantNotes((previous) => ({
        ...previous,
        [key]: {
          rating: nextRating,
          discount: discountInput.trim() || "할인 정보 없음",
          review: reviewInput.trim(),
        },
      }));
      return;
    }

    const review = reviewInput.trim();
    const category =
      isOtherCategory(searchCategoryInput)
        ? searchCategoryCustomInput.trim()
        : searchCategoryInput.trim();
    const mainMenu = searchMainMenuInput.trim();
    if (!review) {
      setMapError("한줄평을 입력해주세요.");
      return;
    }
    if (!category || !mainMenu) {
      setMapError("종류와 대표 메뉴를 입력해주세요.");
      return;
    }

    const nextRating = Math.round(Math.max(1, Math.min(5, Number(ratingInput) || 1)));

    try {
      const response = await fetch("/api/restaurants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: selectedRestaurant.name,
          latitude: selectedRestaurant.lat,
          longitude: selectedRestaurant.lng,
          baseLabel: selectedBase,
          category,
          mainMenu,
          // 외부(네이버) 평점과 별개로, 사용자가 입력한 개인 평점은 저장
          rating: nextRating,
          oneLineReview: review,
          discountInfo: discountInput.trim(),
        }),
      });

      const data = (await response.json()) as {
        message?: string;
        duplicateRestaurantId?: number;
        restaurant?: Restaurant;
      };

      if (!response.ok || !data.restaurant) {
        if (response.status === 409) {
          await refreshRegisteredRestaurants();
          if (data.duplicateRestaurantId) {
            setSelectedId(data.duplicateRestaurantId);
          }
          setMapError(data.message ?? "이미 등록된 식당입니다. 기존 식당을 선택해주세요.");
          return;
        }
        throw new Error(data.message ?? "저장에 실패했습니다.");
      }

      const created = { ...data.restaurant, distance: "등록 식당" };
      setBaseRestaurants((prev) => [created, ...prev]);
      setRestaurantResults((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setPanelView("detail");
      setMapError(data.message ?? "식당 정보가 등록되었습니다.");
      setRatingInput("1");
      setDiscountInput("");
      setReviewInput("");
      setSearchCategoryInput("기타");
      setSearchCategoryCustomInput("");
      setSearchMainMenuInput("");
      await refreshRegisteredRestaurants();
    } catch (error) {
      setMapError(error instanceof Error ? error.message : "저장 중 오류가 발생했습니다.");
    }
  };

  const fetchRestaurantReviews = useCallback(async (restaurantId: number, page = 1) => {
    setRestaurantReviewLoading(true);
    setRestaurantReviewError(null);
    try {
      const response = await fetch(`/api/restaurants/${restaurantId}/reviews?page=${page}`);
      const data = (await response.json()) as {
        message?: string;
        averageRating?: number;
        discountInfoSummary?: string;
        discountHistory?: { id: number; discountInfo: string; createdAt: string; nickname: string }[];
        hasMoreDiscountHistory?: boolean;
        reviews?: RestaurantReviewItem[];
        pagination?: { page: number; totalPages: number; totalCount: number };
      };
      if (!response.ok) {
        throw new Error(data.message ?? "리뷰 조회에 실패했습니다.");
      }
      setRestaurantReviewState({
        averageRating: data.averageRating ?? 0,
        discountInfoSummary: data.discountInfoSummary ?? "할인정보 없음",
        discountHistory: data.discountHistory ?? [],
        hasMoreDiscountHistory: data.hasMoreDiscountHistory ?? false,
        reviews: data.reviews ?? [],
        page: data.pagination?.page ?? 1,
        totalPages: data.pagination?.totalPages ?? 1,
        totalCount: data.pagination?.totalCount ?? 0,
      });
    } catch (error) {
      setRestaurantReviewError(error instanceof Error ? error.message : "리뷰 조회에 실패했습니다.");
      setRestaurantReviewState(null);
    } finally {
      setRestaurantReviewLoading(false);
    }
  }, []);

  const refreshRegisteredRestaurants = useCallback(
    async (preserveSelected = true) => {
      try {
        const includeHidden =
          normalizeRoleCode(loggedInUserRef.current?.roleCode) === "admin" ? "?includeHidden=1" : "";
        const response = await fetch(`/api/restaurants${includeHidden}`);
        if (!response.ok) {
          return;
        }
        const data = (await response.json()) as { restaurants?: Restaurant[] };
        const loaded = (data.restaurants ?? []).map((item) => ({
          ...item,
          distance: "등록 식당",
        }));
        setBaseRestaurants(loaded);
        setRestaurantResults(loaded);
        setSelectedId((prev) => {
          if (preserveSelected && loaded.some((item) => item.id === prev)) {
            return prev;
          }
          return loaded[0]?.id ?? -1;
        });
      } catch {
        // Ignore list refresh errors.
      }
    },
    [],
  );

  const handleToggleRestaurantVisibility = useCallback(async () => {
    if (!selectedRestaurant || selectedRestaurant.id <= 0 || !isAdmin) {
      return;
    }
    const nextHidden = !Boolean(selectedRestaurant.isHidden);
    const confirmed = window.confirm(
      nextHidden
        ? "이 식당을 미표시 처리하시겠습니까?"
        : "이 식당을 다시 표시하시겠습니까?",
    );
    if (!confirmed) {
      return;
    }
    try {
      const response = await fetch(`/api/restaurants/${selectedRestaurant.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: nextHidden }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "식당 표시 상태 변경에 실패했습니다.");
      }
      await refreshRegisteredRestaurants();
      setMapError(data.message ?? "식당 표시 상태가 변경되었습니다.");
    } catch (error) {
      setMapError(error instanceof Error ? error.message : "식당 표시 상태 변경에 실패했습니다.");
    }
  }, [isAdmin, refreshRegisteredRestaurants, selectedRestaurant]);

  const handleDeleteRestaurant = useCallback(async () => {
    if (!selectedRestaurant || selectedRestaurant.id <= 0 || !isAdmin) {
      return;
    }
    const confirmed = window.confirm(
      `[${selectedRestaurant.name}] 식당을 삭제하시겠습니까?\n삭제하면 리뷰/할인정보도 함께 제거됩니다.`,
    );
    if (!confirmed) {
      return;
    }
    try {
      const response = await fetch(`/api/restaurants/${selectedRestaurant.id}`, {
        method: "DELETE",
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "식당 삭제에 실패했습니다.");
      }
      await refreshRegisteredRestaurants(false);
      setPanelView("list");
      setMapError(data.message ?? "식당이 삭제되었습니다.");
    } catch (error) {
      setMapError(error instanceof Error ? error.message : "식당 삭제에 실패했습니다.");
    }
  }, [isAdmin, refreshRegisteredRestaurants, selectedRestaurant]);

  const openRestaurantEditModal = useCallback(() => {
    if (!selectedRestaurant || !isRegisteredRestaurant || selectedRestaurant.id <= 0) {
      return;
    }
    const matchedCategory = PRIMARY_CATEGORIES.find(
      (category) => category !== "기타" && category === selectedRestaurant.category,
    );
    setEditCategoryInput(matchedCategory ?? "기타");
    setEditCategoryCustomInput(matchedCategory ? "" : selectedRestaurant.category || "");
    setEditMainMenuInput(selectedRestaurant.mainMenu ?? "");
    setEditRestaurantError(null);
    setIsRestaurantEditModalOpen(true);
  }, [isRegisteredRestaurant, selectedRestaurant]);

  const handleSaveRestaurantEdit = useCallback(async () => {
    if (!selectedRestaurant || selectedRestaurant.id <= 0) {
      return;
    }
    const category =
      isOtherCategory(editCategoryInput)
        ? editCategoryCustomInput.trim()
        : editCategoryInput.trim();
    const mainMenu = editMainMenuInput.trim();
    if (!category || !mainMenu) {
      setEditRestaurantError("음식 종류와 대표 메뉴를 입력해주세요.");
      return;
    }

    setEditRestaurantLoading(true);
    setEditRestaurantError(null);
    try {
      const response = await fetch(`/api/restaurants/${selectedRestaurant.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, mainMenu }),
      });
      const data = (await response.json()) as {
        message?: string;
        restaurant?: { id: number; category: string; mainMenu?: string };
      };
      if (!response.ok || !data.restaurant) {
        throw new Error(data.message ?? "수정에 실패했습니다.");
      }

      setBaseRestaurants((prev) =>
        prev.map((item) =>
          item.id === data.restaurant?.id
            ? { ...item, category: data.restaurant.category, mainMenu: data.restaurant.mainMenu ?? "" }
            : item,
        ),
      );
      setRestaurantResults((prev) =>
        prev.map((item) =>
          item.id === data.restaurant?.id
            ? { ...item, category: data.restaurant.category, mainMenu: data.restaurant.mainMenu ?? "" }
            : item,
        ),
      );
      setMapError(data.message ?? "식당 정보가 수정되었습니다.");
      setIsRestaurantEditModalOpen(false);
      await refreshRegisteredRestaurants();
    } catch (error) {
      setEditRestaurantError(error instanceof Error ? error.message : "수정 중 오류가 발생했습니다.");
    } finally {
      setEditRestaurantLoading(false);
    }
  }, [
    editCategoryCustomInput,
    editCategoryInput,
    editMainMenuInput,
    refreshRegisteredRestaurants,
    selectedRestaurant,
  ]);

  const fetchBranches = useCallback(async () => {
    try {
      const response = await fetch("/api/branches");
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as {
        branches?: {
          id: number;
          label: string;
          address: string;
          lat: number | null;
          lng: number | null;
          markerType?: "home" | "factory" | "office";
        }[];
      };
      const branches = data.branches ?? [];
      if (branches.length > 0) {
        setBaseLocations(
          branches.map((item) => ({
            ...item,
            markerType: item.markerType ?? "office",
          })),
        );
        setSelectedBase((prev) => (branches.some((item) => item.label === prev) ? prev : branches[0].label));
      }
    } catch {
      // Ignore branch fetch errors and keep defaults.
    }
  }, [normalizeRoleCode]);

  const handleSaveBranch = useCallback(async () => {
    const label = newBranchLabel.trim();
    const address = newBranchAddress.trim();
    if (!label || !address) {
      setBranchError("명칭과 주소를 입력해주세요.");
      return;
    }

    setBranchSaving(true);
    setBranchError(null);
    try {
      let resolvedLat: number | null = null;
      let resolvedLng: number | null = null;
      if (geocoderRef.current && window.kakao?.maps?.services) {
        await new Promise<void>((resolve) => {
          geocoderRef.current.addressSearch(address, (result: any[], status: string) => {
            if (status === window.kakao.maps.services.Status.OK && result[0]) {
              resolvedLat = Number(result[0].y);
              resolvedLng = Number(result[0].x);
            }
            resolve();
          });
        });
      }

      const response = await fetch("/api/branches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label,
          address,
          latitude: resolvedLat,
          longitude: resolvedLng,
          markerType: "office",
        }),
      });
      const data = (await response.json()) as {
        message?: string;
        branch?: { label: string };
      };
      if (!response.ok || !data.branch) {
        throw new Error(data.message ?? "지사 저장에 실패했습니다.");
      }

      await fetchBranches();
      setSelectedBase(data.branch.label);
      setIsBranchModalOpen(false);
      setNewBranchLabel("");
      setNewBranchAddress("");
      setMapError(data.message ?? "지사가 등록되었습니다.");
    } catch (error) {
      setBranchError(error instanceof Error ? error.message : "지사 저장 중 오류가 발생했습니다.");
    } finally {
      setBranchSaving(false);
    }
  }, [fetchBranches, newBranchAddress, newBranchLabel]);

  const handleSaveMyReview = useCallback(async () => {
    if (!selectedRestaurant || !isRegisteredRestaurant) {
      return;
    }
    if (!loggedInUser) {
      setMapError("로그인 후 작성 가능합니다.");
      return;
    }

    const nextRating = Math.round(Math.max(0, Math.min(5, Number(ratingInput) || 0)));
    const nextReview = reviewInput.trim();
    if (!nextReview) {
      setMapError("한줄평을 입력해주세요.");
      return;
    }

    try {
      const endpoint = editingReviewId
        ? `/api/restaurants/${selectedRestaurant.id}/reviews/${editingReviewId}`
        : `/api/restaurants/${selectedRestaurant.id}/reviews`;
      const method = editingReviewId ? "PATCH" : "POST";
      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rating: nextRating,
          review: nextReview,
          discountInfo: discountInput.trim(),
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "저장에 실패했습니다.");
      }

      setMapError(data.message ?? "내 평점/한줄평이 저장되었습니다.");
      await fetchRestaurantReviews(selectedRestaurant.id, 1);
      await refreshRegisteredRestaurants();
      setRatingInput("1");
      setDiscountInput("");
      setReviewInput("");
      setEditingReviewId(null);
    } catch (error) {
      setMapError(error instanceof Error ? error.message : "저장에 실패했습니다.");
    }
  }, [
    discountInput,
    fetchRestaurantReviews,
    refreshRegisteredRestaurants,
    editingReviewId,
    isRegisteredRestaurant,
    loggedInUser,
    ratingInput,
    reviewInput,
    selectedRestaurant,
  ]);

  useEffect(() => {
    if (!selectedRestaurant || !isRegisteredRestaurant) {
      setRestaurantReviewState(null);
      setRestaurantReviewError(null);
      setIsDiscountHistoryOpen(false);
      setEditingReviewId(null);
      return;
    }
    void fetchRestaurantReviews(selectedRestaurant.id, 1);
  }, [fetchRestaurantReviews, isRegisteredRestaurant, selectedRestaurant]);

  const handleEditReviewStart = useCallback((item: RestaurantReviewItem) => {
    setEditingReviewId(item.id);
    setRatingInput(String(item.rating));
    setReviewInput(item.review);
  }, []);

  const handleDeleteMyReview = useCallback(async (reviewId: number) => {
    if (!selectedRestaurant) {
      return;
    }
    try {
      const response = await fetch(`/api/restaurants/${selectedRestaurant.id}/reviews/${reviewId}`, {
        method: "DELETE",
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "삭제에 실패했습니다.");
      }
      setMapError(data.message ?? "삭제되었습니다.");
      setEditingReviewId(null);
      setReviewInput("");
      await fetchRestaurantReviews(selectedRestaurant.id, 1);
      await refreshRegisteredRestaurants();
    } catch (error) {
      setMapError(error instanceof Error ? error.message : "삭제에 실패했습니다.");
    }
  }, [fetchRestaurantReviews, refreshRegisteredRestaurants, selectedRestaurant]);

  const requestNicknameSuggestions = useCallback(async () => {
    setNicknameLoading(true);
    setSignupError(null);
    try {
      const response = await fetch("/api/auth/nickname-suggestion", {
        method: "POST",
      });
      const data = (await response.json()) as { suggestions?: string[]; message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "별명 추천을 불러오지 못했습니다.");
      }
      const suggestions = data.suggestions ?? [];
      setNicknameSuggestions(suggestions);
      if (suggestions[0]) {
        setSignupNickname(suggestions[0]);
      }
    } catch (error) {
      setSignupError(error instanceof Error ? error.message : "별명 추천에 실패했습니다.");
    } finally {
      setNicknameLoading(false);
    }
  }, []);

  const handleSignupSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setSignupLoading(true);
      setSignupError(null);
      setSignupMessage(null);

      try {
        const response = await fetch("/api/auth/signup", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            username: signupUsername,
            password: signupPassword,
            passwordConfirm: signupPasswordConfirm,
            nickname: signupNickname,
            inviteKey: signupInviteKey,
          }),
        });

        const data = (await response.json()) as {
          message?: string;
          user?: AuthUser;
        };
        if (!response.ok) {
          if (response.status === 403) {
            window.alert("인증키가 올바르지 않습니다.");
          }
          throw new Error(data.message ?? "회원가입에 실패했습니다.");
        }

        if (data.user) {
          setLoggedInUser(data.user);
        }
        setSignupMessage(data.message ?? "회원가입이 완료되었습니다.");
        setSignupPassword("");
        setSignupPasswordConfirm("");
        setIsSignupModalOpen(false);
      } catch (error) {
        setSignupError(error instanceof Error ? error.message : "회원가입 요청에 실패했습니다.");
      } finally {
        setSignupLoading(false);
      }
    },
    [signupInviteKey, signupNickname, signupPassword, signupPasswordConfirm, signupUsername],
  );

  const handleLoginSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setLoginLoading(true);
      setLoginError(null);
      setIsLoginLocked(false);
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            username: loginUsername,
            password: loginPassword,
          }),
        });
        const data = (await response.json()) as {
          message?: string;
          locked?: boolean;
          user?: AuthUser;
        };
        if (!response.ok) {
          setIsLoginLocked(Boolean(data.locked) || response.status === 423);
          setLoginError(data.message ?? "로그인에 실패했습니다.");
          return;
        }
        if (!data.user) {
          setLoginError(data.message ?? "로그인에 실패했습니다.");
          return;
        }
        setLoggedInUser(data.user);
        setIsForcePasswordResetModalOpen(Boolean(data.user.requirePasswordChange));
        setForcePasswordCurrent("");
        setForcePasswordNew("");
        setForcePasswordConfirm("");
        setForcePasswordError(null);
        setForcePasswordSuccess(null);
        setIsLoginModalOpen(false);
        setLoginPassword("");
      } catch (error) {
        setLoginError(error instanceof Error ? error.message : "로그인 요청에 실패했습니다.");
      } finally {
        setLoginLoading(false);
      }
    },
    [loginPassword, loginUsername],
  );

  const handleLogout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setLoggedInUser(null);
    setIsAccountMenuOpen(false);
    setIsForcePasswordResetModalOpen(false);
  }, []);

  const handleForcePasswordReset = useCallback(async () => {
    if (!forcePasswordCurrent || !forcePasswordNew || !forcePasswordConfirm) {
      setForcePasswordError("현재 비밀번호와 새 비밀번호를 모두 입력해주세요.");
      return;
    }
    setForcePasswordLoading(true);
    setForcePasswordError(null);
    setForcePasswordSuccess(null);
    try {
      const response = await fetch("/api/auth/password-change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: forcePasswordCurrent,
          newPassword: forcePasswordNew,
          newPasswordConfirm: forcePasswordConfirm,
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "비밀번호 재설정에 실패했습니다.");
      }
      setForcePasswordSuccess(data.message ?? "비밀번호가 변경되었습니다.");
      setForcePasswordCurrent("");
      setForcePasswordNew("");
      setForcePasswordConfirm("");
      setLoggedInUser((prev) => (prev ? { ...prev, requirePasswordChange: false } : prev));
      setIsForcePasswordResetModalOpen(false);
      setMapError("비밀번호가 변경되었습니다.");
    } catch (error) {
      setForcePasswordError(
        error instanceof Error ? error.message : "비밀번호 재설정 요청에 실패했습니다.",
      );
    } finally {
      setForcePasswordLoading(false);
    }
  }, [forcePasswordConfirm, forcePasswordCurrent, forcePasswordNew]);

  const handleSubmitAdminRequest = useCallback(async () => {
    const username = adminRequestUsername.trim();
    const nickname = adminRequestNickname.trim();
    if (!username || !nickname) {
      setAdminRequestError("아이디와 별명을 입력해주세요.");
      return;
    }
    setAdminRequestSubmitting(true);
    setAdminRequestError(null);
    setAdminRequestSuccess(null);
    try {
      const response = await fetch("/api/admin-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          nickname,
          category: "password_reset",
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "관리자 요청 접수에 실패했습니다.");
      }
      setAdminRequestSuccess(data.message ?? "관리자 요청이 접수되었습니다.");
      setAdminRequestNickname("");
    } catch (error) {
      setAdminRequestError(error instanceof Error ? error.message : "관리자 요청 접수에 실패했습니다.");
    } finally {
      setAdminRequestSubmitting(false);
    }
  }, [adminRequestNickname, adminRequestUsername]);

  const handleOpenAdminRequestList = useCallback(async () => {
    setAdminRequestListLoading(true);
    setAdminRequestListError(null);
    try {
      const response = await fetch("/api/admin-requests");
      const data = (await response.json()) as {
        message?: string;
        requests?: AdminRequestItem[];
      };
      if (!response.ok) {
        throw new Error(data.message ?? "관리자 요청 목록 조회에 실패했습니다.");
      }
      setAdminRequests(data.requests ?? []);
      setIsAdminRequestListModalOpen(true);
    } catch (error) {
      setAdminRequestListError(
        error instanceof Error ? error.message : "관리자 요청 목록 조회에 실패했습니다.",
      );
    } finally {
      setAdminRequestListLoading(false);
    }
  }, []);

  const fetchStats = useCallback(async (period: StatsPeriod, shift = 0) => {
    setStatsLoading(true);
    setStatsError(null);
    try {
      const response = await fetch(`/api/stats/leaderboard?period=${period}&shift=${shift}`);
      const data = (await response.json()) as StatsResponse;
      if (!response.ok) {
        throw new Error(data.message ?? "통계 조회에 실패했습니다.");
      }
      setStatsData({
        registeredTop: data.registeredTop ?? [],
        reviewTop: data.reviewTop ?? [],
      });
      setStatsPeriod(period);
      setStatsShift(data.shift ?? shift);
      setStatsPeriodLabel(data.periodLabel ?? "");
    } catch (error) {
      setStatsError(error instanceof Error ? error.message : "통계 조회에 실패했습니다.");
    } finally {
      setStatsLoading(false);
    }
  }, []);

  const handleOpenStatsModal = useCallback(() => {
    setIsStatsModalOpen(true);
    void fetchStats(statsPeriod, statsShift);
  }, [fetchStats, statsPeriod, statsShift]);

  const handleProcessPasswordResetRequest = useCallback(
    async (item: AdminRequestItem) => {
      if (item.status === "done") {
        setMapError("이미 처리된 요청입니다.");
        return;
      }
      const confirmed = window.confirm(
        `[${item.username} / ${item.nickname}] 요청의 패스워드를 아이디+1234로 초기화할까요?`,
      );
      if (!confirmed) {
        return;
      }
      setAdminRequestProcessingId(item.id);
      try {
        const response = await fetch("/api/admin-requests", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: item.id,
            username: item.username,
            nickname: item.nickname,
          }),
        });
        const data = (await response.json()) as { message?: string };
        if (!response.ok) {
          throw new Error(data.message ?? "요청 처리에 실패했습니다.");
        }
        setAdminRequests((prev) =>
          prev.map((request) => (request.id === item.id ? { ...request, status: "done" } : request)),
        );
        setMapError(data.message ?? "패스워드가 초기화되었습니다.");
      } catch (error) {
        setMapError(error instanceof Error ? error.message : "요청 처리에 실패했습니다.");
      } finally {
        setAdminRequestProcessingId(null);
      }
    },
    [],
  );

  useEffect(() => {
    const restoreSession = async () => {
      try {
        const response = await fetch("/api/auth/session");
        if (!response.ok) {
          return;
        }
        const data = (await response.json()) as {
          user?: AuthUser;
        };
        if (data.user) {
          setLoggedInUser(data.user);
          setIsForcePasswordResetModalOpen(Boolean(data.user.requirePasswordChange));
        }
      } catch {
        // Ignore session restore errors on initial load.
      }
    };
    void restoreSession();
  }, []);

  useEffect(() => {
    void Promise.all([refreshRegisteredRestaurants(false), fetchBranches()]);
  }, [fetchBranches, refreshRegisteredRestaurants]);

  useEffect(() => {
    if (!isAccountMenuOpen) {
      return;
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (!accountMenuRef.current) {
        return;
      }
      if (!accountMenuRef.current.contains(event.target as Node)) {
        setIsAccountMenuOpen(false);
      }
    };

    window.addEventListener("mousedown", handleClickOutside);
    return () => window.removeEventListener("mousedown", handleClickOutside);
  }, [isAccountMenuOpen]);

  useEffect(() => {
    if (!isRecommendLoading) {
      setRecommendThinkingFrameIndex(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecommendThinkingFrameIndex((prev) => (prev + 1) % RECOMMEND_THINKING_FRAMES.length);
    }, 900);
    return () => window.clearInterval(timer);
  }, [isRecommendLoading]);

  useEffect(() => {
    setIsMobileReviewComposerOpen(false);
  }, [panelView, selectedId]);

  useEffect(() => {
    if (panelView !== "list" && isMobileListCollapsed) {
      setIsMobileListCollapsed(false);
    }
  }, [isMobileListCollapsed, panelView]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-slate-950 text-white">
      {process.env.NEXT_PUBLIC_KAKAO_MAP_KEY ? (
        <Script
          src={`https://dapi.kakao.com/v2/maps/sdk.js?appkey=${process.env.NEXT_PUBLIC_KAKAO_MAP_KEY}&autoload=false&libraries=services`}
          strategy="afterInteractive"
          onLoad={initializeKakaoMap}
          onError={() =>
            setMapError("카카오맵 SDK 로드에 실패했습니다. 네트워크 상태를 확인해주세요.")
          }
        />
      ) : null}

      <section
        className="absolute inset-0 bg-[radial-gradient(circle_at_20%_20%,_#0ea5e9_0,_transparent_35%),radial-gradient(circle_at_80%_25%,_#8b5cf6_0,_transparent_40%),linear-gradient(160deg,_#0f172a,_#020617)]"
        aria-label="지도 영역"
      >
        <div ref={mapContainerRef} className="absolute inset-0" />
        <div className="absolute inset-0 opacity-30 [background-image:linear-gradient(rgba(148,163,184,0.15)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,0.15)_1px,transparent_1px)] [background-size:48px_48px]" />
        {!process.env.NEXT_PUBLIC_KAKAO_MAP_KEY ? (
          <div className="absolute left-1/2 top-20 z-40 -translate-x-1/2 rounded-xl border border-amber-300/50 bg-amber-500/20 px-4 py-2 text-sm text-amber-100 backdrop-blur">
            `NEXT_PUBLIC_KAKAO_MAP_KEY`가 비어 있어 지도 배경으로 표시됩니다.
          </div>
        ) : null}
      </section>

      <header className="pointer-events-none absolute inset-x-0 top-0 z-30 p-2 md:p-6">
        <form
          onSubmit={handleSearchSubmit}
          className="pointer-events-auto mx-auto hidden max-w-7xl flex-wrap items-center gap-2 rounded-2xl border border-white/20 bg-slate-900/58 p-2 md:flex md:flex-nowrap md:gap-3 md:p-3 shadow-[0_14px_40px_rgba(2,6,23,0.5)] backdrop-blur-xl"
        >
          <span className="hidden items-center gap-2 rounded-lg px-2 py-1 text-sm font-extrabold tracking-wide md:inline-flex">
            <img src="/brand/camatji-icon.png" alt="" className="h-9 w-9 rounded-full object-cover" />
            <span className="text-base font-black text-white drop-shadow-[0_2px_10px_rgba(15,23,42,0.45)]">
              CAMATJI
            </span>
          </span>
          <select
            value={selectedBase}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "__add_branch__") {
                setIsBranchModalOpen(true);
                setBranchError(null);
                return;
              }
              setSelectedBase(value);
            }}
            className="h-10 w-[42%] min-w-[120px] rounded-xl border border-white/20 bg-slate-800/80 px-3 text-sm outline-none md:w-auto"
          >
            {baseLocations.map((base) => (
              <option key={base.id} value={base.label}>
                {base.label}
              </option>
            ))}
            {normalizeRoleCode(loggedInUser?.roleCode) === "admin" ? (
              <option value="__add_branch__">+ 지사 추가</option>
            ) : null}
          </select>
          <select
            value={searchMode}
            onChange={(event) => setSearchMode(event.target.value as SearchMode)}
            className="h-10 w-[38%] min-w-[100px] rounded-xl border border-white/20 bg-slate-800/80 px-3 text-sm outline-none md:w-auto"
          >
            <option value="name">식당 검색</option>
            <option value="recommend">추천 검색</option>
          </select>
          <input
            className="h-10 w-full rounded-xl border border-white/15 bg-slate-800/65 px-4 text-sm outline-none placeholder:text-slate-400 md:flex-1"
            placeholder={
              searchMode === "recommend"
                ? '예: 오늘은 국물 있는 따뜻한 음식 추천해줘'
                : "검색하고자 하는 식당을 입력하세요"
            }
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
          />
          <button
            type="submit"
            disabled={isRecommendLoading}
            className="rounded-xl border border-orange-300/30 bg-orange-500/85 px-3 py-2 text-sm font-semibold transition hover:bg-orange-500 md:px-4"
          >
            {isRecommendLoading ? "AI 분석 중..." : "검색"}
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchInput("");
              setAppliedQuery("");
              setMapError(null);
              setIsLoginRequiredDialogOpen(false);
              setIsRecommendLoading(false);
              setRestaurantResults(baseRestaurants);
              setRecommendReasonLines([]);
              setSelectedId(baseRestaurants[0]?.id ?? -1);
              setPanelView("list");
              if (mapRef.current && window.kakao?.maps) {
                mapRef.current.setLevel(5);
                mapRef.current.panTo(
                  new window.kakao.maps.LatLng(currentBaseCoord.lat, currentBaseCoord.lng),
                );
              }
            }}
            className="rounded-xl border border-white/20 bg-slate-800/75 px-3 py-2 text-sm font-medium transition hover:bg-slate-700/80 md:px-4"
          >
            초기화
          </button>
          <button
            type="button"
            onClick={() => {
              if (!loggedInUser) {
                setMapError("로그인 후 등록모드를 사용할 수 있습니다.");
                return;
              }
              setIsRegisterMode((prev) => !prev);
            }}
            className={`rounded-xl border px-4 py-2 text-sm font-medium transition md:hidden ${
              isRegisterMode
                ? "border-orange-300/40 bg-orange-500/85 text-white"
                : "border-white/20 bg-slate-800/75 hover:bg-slate-700/80"
            }`}
          >
            {isRegisterMode ? "등록모드 ON" : "등록모드"}
          </button>
          {loggedInUser ? (
            <div className="hidden items-center gap-2 md:flex">
              <button
                type="button"
                onClick={handleOpenStatsModal}
                className="rounded-xl border border-violet-300/40 bg-violet-500/20 px-4 py-2 text-sm font-medium text-violet-100 transition hover:bg-violet-500/30"
              >
                통계
              </button>
              <div ref={accountMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setIsAccountMenuOpen((prev) => !prev)}
                  className="flex items-center gap-2 rounded-xl border border-emerald-300/30 bg-emerald-500/20 px-4 py-2 text-sm font-medium text-emerald-100"
                >
                  <span>{loggedInUser.nickname}</span>
                  {accountRoleBadge ? (
                    <span
                      className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-emerald-200/60 bg-emerald-100/20 text-[11px] font-bold text-emerald-50"
                      title={accountRoleBadge.title}
                      aria-label={accountRoleBadge.title}
                    >
                      {accountRoleBadge.label}
                    </span>
                  ) : null}
                </button>
                {isAccountMenuOpen ? (
                  <div className="absolute right-0 top-12 z-[70] w-40 rounded-xl border border-white/20 bg-slate-900/95 p-1 shadow-[0_16px_32px_rgba(2,6,23,0.5)]">
                    <button
                      type="button"
                      onClick={() => {
                        setIsAccountMenuOpen(false);
                        window.alert("패스워드 변경 기능은 다음 단계에서 연결하겠습니다.");
                      }}
                      className="w-full rounded-lg px-3 py-2 text-left text-sm text-slate-100 transition hover:bg-slate-800/90"
                    >
                      패스워드 변경
                    </button>
                    {isAdmin ? (
                      <button
                        type="button"
                        onClick={() => {
                          setIsAccountMenuOpen(false);
                          void handleOpenAdminRequestList();
                        }}
                        className="w-full rounded-lg px-3 py-2 text-left text-sm text-slate-100 transition hover:bg-slate-800/90"
                      >
                        관리자요청
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full rounded-lg px-3 py-2 text-left text-sm text-rose-200 transition hover:bg-slate-800/90"
                    >
                      로그아웃
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={handleOpenStatsModal}
                className="hidden rounded-xl border border-violet-300/40 bg-violet-500/20 px-4 py-2 text-sm font-medium text-violet-100 transition hover:bg-violet-500/30 md:block"
              >
                통계
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsLoginModalOpen(true);
                  setLoginError(null);
                  setIsLoginLocked(false);
                }}
                className="hidden rounded-xl border border-cyan-300/40 bg-cyan-500/20 px-4 py-2 text-sm font-medium text-cyan-100 transition hover:bg-cyan-500/30 md:block"
              >
                로그인
              </button>
            </>
          )}
        </form>
        <div className="pointer-events-auto mx-auto mt-2 hidden max-w-7xl flex-wrap items-center gap-2 md:flex">
          <p className="inline-flex rounded-xl border border-white/20 bg-slate-900/55 px-3 py-1 text-xs text-slate-200 shadow-[0_10px_24px_rgba(15,23,42,0.45)] backdrop-blur-xl">
            기준 위치: {baseLocations.find((base) => base.label === selectedBase)?.address ?? "-"}
          </p>
          {appliedQuery ? (
            <p className="inline-flex rounded-xl border border-cyan-200/30 bg-cyan-500/20 px-3 py-1 text-xs text-cyan-100 shadow-[0_10px_24px_rgba(34,211,238,0.25)] backdrop-blur-xl">
              {searchMode === "recommend" ? "AI 추천 검색" : "검색어"}: {appliedQuery} ({visibleRestaurantResults.length}건)
            </p>
          ) : null}
          <p className="inline-flex rounded-xl border border-white/20 bg-slate-900/55 px-3 py-1 text-xs text-slate-200 shadow-[0_10px_24px_rgba(15,23,42,0.45)] backdrop-blur-xl">
            {loggedInUser
              ? "데스크탑: 지도 클릭으로 등록 / 모바일: 등록모드 ON 후 지도 탭"
              : "비로그인 상태에서는 선택된 식당 정보만 조회할 수 있습니다."}
          </p>
        </div>
      </header>

      <div
        className="pointer-events-auto absolute left-3 z-40 md:hidden"
        style={{ top: "calc(env(safe-area-inset-top) + 0.5rem)" }}
      >
        <button
          type="button"
          onClick={() => setIsMobileIntroOpen(true)}
          className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-slate-900/75 px-3 py-1 text-[12px] font-extrabold tracking-wide text-white shadow-[0_8px_24px_rgba(15,23,42,0.45)]"
        >
          <img src="/brand/camatji-icon.png" alt="" className="h-9 w-9 rounded-full object-cover" />
          <span className="text-[13px] font-black text-white">CAMATJI</span>
        </button>
      </div>

      <div
        className="pointer-events-auto absolute right-3 z-40 flex items-center gap-2 md:hidden"
        style={{ top: "calc(env(safe-area-inset-top) + 0.5rem)" }}
      >
        {loggedInUser ? (
          <span className="inline-flex max-w-[96px] items-center rounded-full border border-emerald-300/40 bg-emerald-500/25 px-3 py-1 text-[11px] font-semibold text-emerald-100 shadow-[0_8px_24px_rgba(16,185,129,0.28)]">
            <span className="truncate">{loggedInUser.nickname}</span>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => {
              setIsLoginModalOpen(true);
              setLoginError(null);
              setIsLoginLocked(false);
            }}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-cyan-300/40 bg-cyan-500/85 text-base text-white shadow-[0_8px_24px_rgba(34,211,238,0.35)]"
            aria-label="로그인"
            title="로그인"
          >
            👤
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setIsMobileSearchOpen(true);
            setMapError(null);
          }}
          className="rounded-full border border-cyan-300/40 bg-cyan-500/85 px-4 py-2 text-xs font-semibold text-white shadow-[0_8px_24px_rgba(34,211,238,0.35)]"
        >
          검색
        </button>
        <button
          type="button"
          onClick={() => {
            if (!loggedInUser) {
              setMapError("로그인 후 등록모드를 사용할 수 있습니다.");
              return;
            }
            setIsRegisterMode((prev) => !prev);
          }}
          className={`rounded-full border px-3 py-2 text-xs font-semibold transition ${
            isRegisterMode
              ? "border-orange-300/50 bg-orange-500/85 text-white"
              : "border-white/25 bg-slate-800/85 text-slate-100"
          }`}
        >
          {isRegisterMode ? "등록 ON" : "등록"}
        </button>
      </div>

      {isMobileSearchOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[82] flex items-start justify-center bg-slate-950/70 p-3 backdrop-blur-sm md:hidden">
          <form
            onSubmit={handleSearchSubmit}
            className="mt-10 w-full rounded-2xl border border-white/20 bg-slate-900/95 p-3 shadow-[0_20px_50px_rgba(2,6,23,0.6)]"
          >
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-100">검색</p>
              <button
                type="button"
                onClick={() => setIsMobileSearchOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs text-slate-200"
              >
                닫기
              </button>
            </div>
            <div className="space-y-2">
              <select
                value={selectedBase}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "__add_branch__") {
                    setIsBranchModalOpen(true);
                    setBranchError(null);
                    return;
                  }
                  setSelectedBase(value);
                }}
                className="h-10 w-full rounded-xl border border-white/20 bg-slate-800/80 px-3 text-sm outline-none"
              >
                {baseLocations.map((base) => (
                  <option key={base.id} value={base.label}>
                    {base.label}
                  </option>
                ))}
                {normalizeRoleCode(loggedInUser?.roleCode) === "admin" ? (
                  <option value="__add_branch__">+ 지사 추가</option>
                ) : null}
              </select>
              <select
                value={searchMode}
                onChange={(event) => setSearchMode(event.target.value as SearchMode)}
                className="h-10 w-full rounded-xl border border-white/20 bg-slate-800/80 px-3 text-sm outline-none"
              >
                <option value="name">식당 검색</option>
                <option value="recommend">추천 검색</option>
              </select>
              <input
                className="h-10 w-full rounded-xl border border-white/15 bg-slate-800/65 px-4 text-sm outline-none placeholder:text-slate-400"
                placeholder={
                  searchMode === "recommend"
                    ? "예: 오늘은 국물 있는 따뜻한 음식 추천해줘"
                    : "검색하고자 하는 식당을 입력하세요"
                }
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isRecommendLoading}
                  className="flex-1 rounded-xl border border-orange-300/30 bg-orange-500/85 px-3 py-2 text-sm font-semibold"
                >
                  {isRecommendLoading ? "AI 분석 중..." : "검색"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setAppliedQuery("");
                    setMapError(null);
                    setIsLoginRequiredDialogOpen(false);
                    setIsRecommendLoading(false);
                    setRestaurantResults(baseRestaurants);
                    setRecommendReasonLines([]);
                    setSelectedId(baseRestaurants[0]?.id ?? -1);
                    setPanelView("list");
                    if (mapRef.current && window.kakao?.maps) {
                      mapRef.current.setLevel(5);
                      mapRef.current.panTo(
                        new window.kakao.maps.LatLng(currentBaseCoord.lat, currentBaseCoord.lng),
                      );
                    }
                  }}
                  className="rounded-xl border border-white/20 bg-slate-800/75 px-3 py-2 text-sm font-medium"
                >
                  초기화
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}

      {isMobileIntroOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[83] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm md:hidden">
          <div className="w-full max-w-xs rounded-2xl border border-orange-300/40 bg-slate-900/95 p-4 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-orange-200">CAMATJI 소개</p>
              <button
                type="button"
                onClick={() => setIsMobileIntroOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-[11px] text-slate-200"
              >
                닫기
              </button>
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-slate-200">
              CAMATJI는 기준 위치 주변의 등록 식당을 지도에서 쉽게 찾고, 리뷰와 평점을 기록하며,
              AI 추천 검색으로 상황에 맞는 식당을 빠르게 제안받을 수 있는 팀 점심 추천 서비스입니다.
            </p>
          </div>
        </div>
      ) : null}

      {isRecommendLoading ? (
        <div className="pointer-events-auto absolute inset-0 z-[85] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl rounded-2xl border border-violet-200/35 bg-slate-900/95 p-4 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="mb-3 flex items-center justify-center gap-2 text-violet-100">
              <span className="text-sm font-semibold">AI가 식당을 고민중입니다</span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-violet-100 [animation-delay:0ms]" />
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-violet-100 [animation-delay:120ms]" />
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-violet-100 [animation-delay:240ms]" />
              </span>
            </div>
            <div className="overflow-hidden rounded-xl border border-violet-200/30 bg-slate-800/65">
              <img
                src={RECOMMEND_THINKING_FRAMES[recommendThinkingFrameIndex]}
                alt="AI 추천 분석 애니메이션"
                className="h-auto w-full object-cover"
              />
            </div>
          </div>
        </div>
      ) : null}

      <aside className="pointer-events-auto absolute left-6 top-40 z-20 hidden max-h-[calc(100vh-11rem)] w-[360px] overflow-hidden rounded-2xl border border-white/20 bg-slate-900/56 p-4 shadow-[0_20px_50px_rgba(2,6,23,0.5)] backdrop-blur-xl md:block">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">추천 맛집 목록</h2>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-slate-300">정렬</span>
            <select
              value={restaurantSortOption}
              onChange={(event) => setRestaurantSortOption(event.target.value as RestaurantSortOption)}
              className="rounded-md border border-white/20 bg-slate-800/85 px-2 py-1 text-xs text-slate-100 outline-none"
            >
              <option value="rating_desc">평점 높은 순</option>
              <option value="distance_asc">가까운 거리순</option>
              <option value="name_asc">이름 순서</option>
              <option value="name_desc">이름 역순</option>
            </select>
          </div>
        </div>
        <div className="mb-3 rounded-xl border border-white/10 bg-slate-800/45 p-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-[11px] font-semibold text-slate-200">카테고리 선택</p>
              <button
                type="button"
                onClick={() => setSelectedCategoryFilters([])}
                className="rounded-md border border-white/20 px-2 py-0.5 text-[11px] text-slate-200"
              >
                모두해제
              </button>
            </div>
            <button
              type="button"
              onClick={() => setIsCategoryFilterExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-200"
            >
              <span>{isCategoryFilterExpanded ? "접기" : "열기"}</span>
              <span className={`inline-block transition-transform ${isCategoryFilterExpanded ? "rotate-180" : ""}`}>
                ▼
              </span>
            </button>
          </div>
          {isCategoryFilterExpanded ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {visibleCategoryOptions.map((category) => {
                const selected = selectedCategoryFilters.includes(category);
                return (
                  <button
                    key={category}
                    type="button"
                    onClick={() =>
                      setSelectedCategoryFilters((prev) =>
                        prev.includes(category)
                          ? prev.filter((item) => item !== category)
                          : [...prev, category],
                      )
                    }
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                      selected
                        ? "border-orange-300/60 bg-orange-500/30 text-orange-100"
                        : "border-white/20 bg-slate-700/70 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {category}
                  </button>
                );
              })}
              {visibleCategoryOptions.length === 0 ? (
                <span className="text-[11px] text-slate-400">카테고리 없음</span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="max-h-[calc(100vh-16rem)] space-y-2 overflow-y-auto pr-1">
          {visibleRestaurantResults.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-slate-800/40 p-4 text-sm text-slate-300">
              {restaurantResults.length > 0
                ? "현재 지도 범위에 표시할 식당이 없습니다."
                : "검색 결과가 없습니다."}
            </div>
          ) : (
            <>
              {sortedVisibleRegisteredRestaurants.length > 0 ? (
                <p className="px-1 text-[11px] font-semibold text-emerald-300">등록된 맛집</p>
              ) : null}
              {sortedVisibleRegisteredRestaurants.map((restaurant) => (
                (() => {
                  const info = getDisplayInfo(restaurant);
                  const primaryMenu = getPrimaryMainMenu(restaurant);
                  const distanceLabel = getStraightDistanceLabel(restaurant);
                  return (
                <button
                  key={restaurant.id}
                  type="button"
                  onClick={() => handleSearchResultSelectForRegister(restaurant)}
                  className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                    selectedId === restaurant.id
                      ? "border-orange-400 bg-orange-500/20"
                      : "border-white/15 bg-slate-800/55 hover:bg-slate-800/70"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-100">
                        {restaurant.name} / {primaryMenu}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-slate-300">
                        {restaurant.category} · {info.discount} · {distanceLabel}
                      </p>
                    </div>
                    <div className="shrink-0 rounded-md border border-cyan-300/60 bg-slate-700/80 px-2 py-1 text-xs font-bold text-cyan-100">
                      ★ {info.rating > 0 ? Number(info.rating).toFixed(1) : "0.0"}
                    </div>
                  </div>
                </button>
                  );
                })()
              ))}
              {sortedVisibleKakaoRestaurants.length > 0 ? (
                <p className="px-1 pt-1 text-[11px] font-semibold text-cyan-300">
                  {searchMode === "recommend" ? "AI 추천" : "카카오 검색 결과"}
                </p>
              ) : null}
              {sortedVisibleKakaoRestaurants.map((restaurant) => (
                (() => {
                  const info = getDisplayInfo(restaurant);
                  const primaryMenu = getPrimaryMainMenu(restaurant);
                  const distanceLabel = getStraightDistanceLabel(restaurant);
                  return (
                <button
                  key={restaurant.id}
                  type="button"
                  onClick={() => handleSearchResultSelectForRegister(restaurant)}
                  className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                    selectedId === restaurant.id
                      ? "border-orange-400 bg-orange-500/20"
                      : "border-white/15 bg-slate-800/55 hover:bg-slate-800/70"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-100">
                        {restaurant.name} / {primaryMenu}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-slate-300">
                        {restaurant.category} · {info.discount} · {distanceLabel}
                      </p>
                    </div>
                    <div className="shrink-0 rounded-md border border-cyan-300/60 bg-slate-700/80 px-2 py-1 text-xs font-bold text-cyan-100">
                      ★ {info.rating > 0 ? Number(info.rating).toFixed(1) : "0.0"}
                    </div>
                  </div>
                </button>
                  );
                })()
              ))}
            </>
          )}
          {searchMode === "recommend" && recommendReasonLines.length > 0 ? (
            <div className="mt-2 flex items-start gap-2 rounded-xl border border-cyan-200/30 bg-cyan-500/10 p-3 text-cyan-100">
              <div
                className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-cyan-200/40 bg-cyan-400/20 text-sm"
                aria-label="AI 추천"
                title="AI 추천"
              >
                🤖
              </div>
              <div className="relative flex-1 rounded-xl border border-cyan-200/35 bg-slate-900/45 px-3 py-2 text-xs leading-relaxed">
                <span className="absolute -left-1 top-2 h-2 w-2 rotate-45 border-b border-l border-cyan-200/35 bg-slate-900/45" />
                {recommendReasonLines.join(" ")}
              </div>
            </div>
          ) : null}
        </div>
      </aside>

      {selectedRestaurant && (
        <aside className="pointer-events-auto absolute right-6 top-40 z-20 hidden max-h-[calc(100vh-11rem)] w-[360px] overflow-y-auto rounded-2xl border border-white/20 bg-slate-900/56 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.5)] backdrop-blur-xl lg:block">
          {(() => {
            const info = getDisplayInfo(selectedRestaurant);
            return (
              <>
          <p className="text-xs text-slate-300">선택된 맛집</p>
          <div className="mt-1 flex items-center justify-between gap-2">
            <h3 className="text-xl font-semibold">
              {selectedRestaurant.name}
              {isAdmin && selectedRestaurant.isHidden ? (
                <span className="ml-2 rounded-full border border-amber-300/60 bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-100">
                  미표시
                </span>
              ) : null}
            </h3>
            {isRegisteredRestaurant ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void openRestaurantEditModal()}
                  className="rounded-md border border-white/20 px-2 py-1 text-xs text-slate-200"
                >
                  수정
                </button>
              </div>
            ) : null}
          </div>
          <div className="mt-2 flex items-center gap-2 text-sm text-slate-300">
            <span className="shrink-0">{selectedRestaurant.category}</span>
            {selectedMainMenus.length > 0 ? (
              <>
                <span className="shrink-0">·</span>
                <span className="min-w-0 truncate">
                  {(isMainMenuExpanded ? selectedMainMenus : selectedMainMenus.slice(0, 3)).join(", ")}
                </span>
                {selectedMainMenus.length > 3 ? (
                  <button
                    type="button"
                    onClick={() => setIsMainMenuExpanded((prev) => !prev)}
                    className="shrink-0 rounded-full border border-white/25 bg-slate-700/80 px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    {isMainMenuExpanded ? "접기" : "..."}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
          {selectedRestaurant.registeredBaseLabel ? (
            <p className="mt-1 text-xs text-slate-300">
              {selectedRestaurant.registeredBaseLabel} 기준
              {selectedRestaurant.baseDistanceKm !== null &&
              selectedRestaurant.baseDistanceKm !== undefined
                ? ` 직선거리 ${selectedRestaurant.baseDistanceKm.toFixed(3)}km`
                : ""}
            </p>
          ) : null}
          {isRegisteredRestaurant ? (
            <>
              <div className="mt-4 space-y-2 text-xs">
                <div className="rounded-xl border-2 border-cyan-300 bg-slate-800/65 p-3 shadow-[0_0_0_2px_rgba(34,211,238,0.22),0_12px_28px_rgba(15,23,42,0.45)]">
                  <p className="text-[11px] font-semibold tracking-wide text-cyan-100">평균 평점</p>
                  <p className="mt-1 flex items-center gap-2 text-3xl font-black leading-none text-white">
                    <span className="text-xl">
                      {renderAverageStars(restaurantReviewState?.averageRating ?? 0)}
                    </span>
                    <span>/</span>
                    <span>{restaurantReviewState ? restaurantReviewState.averageRating.toFixed(1) : "-"}</span>
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-slate-800/65 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate">할인정보: {restaurantReviewState ? restaurantReviewState.discountInfoSummary : "-"}</p>
                    {restaurantReviewState && restaurantReviewState.discountHistory.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => setIsDiscountHistoryOpen((prev) => !prev)}
                        className="rounded border border-white/30 bg-slate-700/80 px-1.5 py-0.5 text-[11px] font-semibold"
                        aria-label="할인정보 이력 보기"
                        title="할인정보 이력 보기"
                      >
                        ...
                      </button>
                    ) : null}
                  </div>
                  {isDiscountHistoryOpen && restaurantReviewState ? (
                    <div className="mt-2 max-h-36 space-y-1 overflow-y-auto rounded border border-white/15 bg-slate-900/75 p-2 text-[11px]">
                      {restaurantReviewState.discountHistory.map((item) => (
                        <div key={item.id} className="rounded border border-white/10 bg-slate-800/70 p-1.5">
                          <p className="font-semibold text-cyan-100">{item.discountInfo}</p>
                          <p className="mt-0.5 text-slate-300">
                            {item.nickname} · {new Date(item.createdAt).toLocaleDateString("ko-KR")}
                          </p>
                        </div>
                      ))}
                      {restaurantReviewState.hasMoreDiscountHistory ? (
                        <p className="text-[10px] text-slate-400">최근 10건만 표시됩니다.</p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="mt-4 rounded-lg border border-white/10 bg-slate-800/55 p-3">
                <p className="text-xs font-semibold text-slate-200">한줄평</p>
                {restaurantReviewLoading ? (
                  <p className="mt-2 text-xs text-slate-300">불러오는 중...</p>
                ) : restaurantReviewError ? (
                  <p className="mt-2 text-xs text-rose-300">{restaurantReviewError}</p>
                ) : restaurantReviewState && restaurantReviewState.reviews.length > 0 ? (
                  <div className="mt-2 space-y-2">
                    {restaurantReviewState.reviews.map((item) => (
                      <div key={item.id} className="rounded-xl border border-white/10 bg-slate-700/60 p-2">
                        <div className="flex items-start gap-2 text-xs text-slate-200">
                          <div className="w-[80%] min-w-0">
                            <div className="flex items-center gap-1 font-semibold text-cyan-200">
                              <span>{item.nickname}</span>
                              <span>{new Date(item.createdAt).toLocaleDateString("ko-KR")}</span>
                              {item.canEdit ? (
                                <button
                                  type="button"
                                  onClick={() => handleEditReviewStart(item)}
                                  className="ml-auto text-[10px] leading-none text-cyan-100/90"
                                  aria-label="내 리뷰 수정"
                                  title="내 리뷰 수정"
                                >
                                  ✏️
                                </button>
                              ) : null}
                            </div>
                            <p className="mt-1 whitespace-pre-line break-words text-xs text-slate-50">
                              {item.review}
                            </p>
                          </div>
                          <div className="w-[20%] min-w-0 border-l border-white/15 pl-2">
                            <div className="flex flex-col items-end gap-1">
                              <div className="w-full rounded-lg border-2 border-cyan-300 bg-slate-700/70 px-2.5 py-0.5 text-center text-sm font-black text-white shadow-[0_0_0_1px_rgba(34,211,238,0.2)]">
                                ⭐ {item.rating.toFixed(1)}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-300">등록된 한줄평이 없습니다.</p>
                )}
                {restaurantReviewState && restaurantReviewState.totalPages > 1 ? (
                  <div className="mt-3 flex flex-wrap gap-1">
                    {Array.from({ length: restaurantReviewState.totalPages }).map((_, index) => {
                      const page = index + 1;
                      return (
                        <button
                          key={page}
                          type="button"
                          onClick={() => void fetchRestaurantReviews(selectedRestaurant.id, page)}
                          className={`rounded px-2 py-1 text-xs ${
                            restaurantReviewState.page === page
                              ? "bg-orange-500 text-white"
                              : "border border-white/20 text-slate-200"
                          }`}
                        >
                          {page}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
              {loggedInUser ? (
                <div className="mt-4 space-y-2 rounded-lg border border-white/10 bg-slate-800/55 p-3">
                  <p className="text-xs font-semibold text-slate-200">내 평점 · 한줄평 저장</p>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={ratingInput}
                      onChange={(event) => setRatingInput(event.target.value)}
                      className="rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                    >
                      <option value="1">★ 1</option>
                      <option value="2">★★ 2</option>
                      <option value="3">★★★ 3</option>
                      <option value="4">★★★★ 4</option>
                      <option value="5">★★★★★ 5</option>
                    </select>
                    <input
                      type="text"
                      value={discountInput}
                      onChange={(event) => setDiscountInput(event.target.value)}
                      placeholder="할인 정보 (선택)"
                      className="rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                    />
                  </div>
                  <input
                    type="text"
                    value={reviewInput}
                    onChange={(event) => setReviewInput(event.target.value)}
                    placeholder="내 한줄평"
                    className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveMyReview()}
                      className="flex-1 rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white"
                    >
                      {editingReviewId ? "내 평점 한줄평 수정" : "내 평점 한줄평 저장"}
                    </button>
                    {editingReviewId ? (
                      <button
                        type="button"
                        onClick={() => void handleDeleteMyReview(editingReviewId)}
                        className="rounded-lg border border-rose-300/40 px-3 py-2 text-sm font-semibold text-rose-200"
                      >
                        삭제
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <p className="mt-4 rounded-lg border border-cyan-300/30 bg-cyan-500/20 px-3 py-2 text-xs text-cyan-100">
                  로그인하면 내 평점과 한줄평을 등록할 수 있습니다.
                </p>
              )}
            </>
          ) : (
            <>
              {/* 평점/할인 기본표시는 외부 평점 연동 전까지 숨김 처리 */}
              <div className="mt-4 space-y-2">
                <label className="block text-xs text-slate-300">
                  내 평점
                  <select
                    value={ratingInput}
                    onChange={(event) => setRatingInput(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  >
                    <option value="1">★ 1</option>
                    <option value="2">★★ 2</option>
                    <option value="3">★★★ 3</option>
                    <option value="4">★★★★ 4</option>
                    <option value="5">★★★★★ 5</option>
                  </select>
                </label>
                <label className="block text-xs text-slate-300">
                  종류
                  <select
                    value={searchCategoryInput}
                    onChange={(event) => setSearchCategoryInput(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  >
                    {PRIMARY_CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {category}
                      </option>
                    ))}
                  </select>
                </label>
                {isOtherCategory(searchCategoryInput) ? (
                  <label className="block text-xs text-slate-300">
                    기타 종류 입력
                    <input
                      type="text"
                      value={searchCategoryCustomInput}
                      onChange={(event) => setSearchCategoryCustomInput(event.target.value)}
                      placeholder="예: 동남아 / 샐러드 / 멕시칸"
                      className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                    />
                  </label>
                ) : null}
                <label className="block text-xs text-slate-300">
                  대표 메뉴
                  <input
                    type="text"
                    value={searchMainMenuInput}
                    onChange={(event) => setSearchMainMenuInput(event.target.value)}
                    placeholder="예: 짜장면 / 제육덮밥"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  />
                </label>
                <label className="block text-xs text-slate-300">
                  할인 정보 (선택)
                  <input
                    type="text"
                    value={discountInput}
                    onChange={(event) => setDiscountInput(event.target.value)}
                    placeholder="예: 임직원 10% 할인"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  />
                </label>
                <label className="block text-xs text-slate-300">
                  한줄평
                  <input
                    type="text"
                    value={reviewInput}
                    onChange={(event) => setReviewInput(event.target.value)}
                    placeholder="한줄평을 입력하세요"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  />
                </label>
              </div>
              {info.review ? (
                <p className="mt-3 rounded-lg border border-white/10 bg-slate-800/65 p-2 text-xs text-slate-200">
                  한줄평: {info.review}
                </p>
              ) : null}
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  className="rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white"
                  onClick={handleSaveNote}
                >
                  정보 저장
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-white/20 px-3 py-2 text-sm font-semibold"
                >
                  즐겨찾기
                </button>
              </div>
            </>
          )}
              </>
            );
          })()}
        </aside>
      )}

      {isDesktopCreateOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-40 hidden items-center justify-center bg-slate-950/45 backdrop-blur-sm md:flex">
          <div className="w-full max-w-md rounded-2xl border border-white/20 bg-slate-900/80 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <h3 className="text-lg font-semibold">새 맛집 등록</h3>
            <p className="mt-1 text-xs text-slate-300">
              지도에서 선택한 위치에 맛집 정보를 등록합니다.
            </p>
            <div className="mt-4 space-y-2">
              <input
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
                placeholder="식당명"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={createCategory}
                  onChange={(event) => setCreateCategory(event.target.value)}
                  className="rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                >
                  {PRIMARY_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
                <input
                  value={createMainMenu}
                  onChange={(event) => setCreateMainMenu(event.target.value)}
                  placeholder="주요메뉴"
                  className="rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                />
              </div>
              {isOtherCategory(createCategory) ? (
                <input
                  value={createCategoryCustom}
                  onChange={(event) => setCreateCategoryCustom(event.target.value)}
                  placeholder="기타 종류 입력"
                  className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                />
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={createRating}
                  onChange={(event) => setCreateRating(event.target.value)}
                  type="number"
                  min={0}
                  max={5}
                  step={1}
                  placeholder="평점"
                  className="rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                />
              </div>
              <input
                value={createDiscount}
                onChange={(event) => setCreateDiscount(event.target.value)}
                placeholder="할인 정보"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                type="text"
                value={createReview}
                onChange={(event) => setCreateReview(event.target.value)}
                placeholder="한줄평"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
            </div>
            <div className="mt-4 flex items-center justify-between gap-2">
              <p className="min-h-5 text-xs text-rose-300">{createFormError ?? ""}</p>
              <div className="flex gap-2">
              <button
                type="button"
                onClick={closeCreateForm}
                className="rounded-lg border border-white/20 px-3 py-2 text-sm"
              >
                취소
              </button>
              <button
                type="button"
                onClick={saveRestaurantFromPending}
                className="rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold"
              >
                등록하기
              </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {isBranchModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[65] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/20 bg-slate-900/90 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">지사 추가</h3>
                <p className="mt-1 text-xs text-slate-300">명칭과 주소를 입력하면 드롭다운에 즉시 반영됩니다.</p>
              </div>
              <button
                type="button"
                onClick={() => setIsBranchModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>
            <div className="mt-4 space-y-2">
              <input
                value={newBranchLabel}
                onChange={(event) => setNewBranchLabel(event.target.value)}
                placeholder="지사 명칭"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                value={newBranchAddress}
                onChange={(event) => setNewBranchAddress(event.target.value)}
                placeholder="지사 주소"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              {branchError ? (
                <p className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-2 text-xs text-rose-100">
                  {branchError}
                </p>
              ) : null}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsBranchModalOpen(false)}
                className="rounded-lg border border-white/20 px-3 py-2 text-sm"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleSaveBranch()}
                disabled={branchSaving}
                className="rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {branchSaving ? "저장 중..." : "저장"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isRestaurantEditModalOpen && selectedRestaurant ? (
        <div className="pointer-events-auto absolute inset-0 z-[66] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/20 bg-slate-900/90 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">식당 정보 수정</h3>
                <p className="mt-1 text-xs text-slate-300">{selectedRestaurant.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsRestaurantEditModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>
            <div className="mt-4 space-y-2">
              <label className="block text-xs text-slate-300">
                식당 종류
                <select
                  value={editCategoryInput}
                  onChange={(event) => setEditCategoryInput(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                >
                  {PRIMARY_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>
              {isOtherCategory(editCategoryInput) ? (
                <label className="block text-xs text-slate-300">
                  기타 종류 입력
                  <input
                    value={editCategoryCustomInput}
                    onChange={(event) => setEditCategoryCustomInput(event.target.value)}
                    placeholder="예: 동남아, 샐러드, 멕시칸"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                  />
                </label>
              ) : null}
              <label className="block text-xs text-slate-300">
                대표 메뉴
                <input
                  value={editMainMenuInput}
                  onChange={(event) => setEditMainMenuInput(event.target.value)}
                  placeholder="예: 짜장면, 탕수육, 군만두"
                  className="mt-1 w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                />
                <span className="mt-1 block text-[11px] text-slate-400">
                  여러 메뉴는 쉼표(,)로 구분해서 입력해주세요.
                </span>
              </label>
              {editRestaurantError ? (
                <p className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-2 text-xs text-rose-100">
                  {editRestaurantError}
                </p>
              ) : null}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              {isAdmin ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleToggleRestaurantVisibility()}
                    className="rounded-lg border border-amber-300/40 px-3 py-2 text-sm text-amber-100"
                  >
                    {selectedRestaurant.isHidden ? "표시" : "미표시"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteRestaurant()}
                    className="rounded-lg border border-rose-300/40 px-3 py-2 text-sm text-rose-200"
                  >
                    삭제
                  </button>
                </div>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsRestaurantEditModalOpen(false)}
                className="rounded-lg border border-white/20 px-3 py-2 text-sm"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleSaveRestaurantEdit()}
                disabled={editRestaurantLoading}
                className="rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {editRestaurantLoading ? "저장 중..." : "저장"}
              </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {isLoginRequiredDialogOpen ? (
        <div className="pointer-events-auto fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="login-required-dialog-title"
            className="w-full max-w-sm rounded-2xl border border-white/20 bg-slate-900 p-5 shadow-[0_24px_60px_rgba(2,6,23,0.65)]"
          >
            <h3 id="login-required-dialog-title" className="text-base font-semibold text-white">
              안내
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-200">
              {LOGIN_REQUIRED_FOR_REGISTER_MESSAGE}
            </p>
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setIsLoginRequiredDialogOpen(false)}
                className="rounded-xl bg-orange-500 px-5 py-2 text-sm font-semibold text-white transition hover:bg-orange-600"
              >
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {mapError ? (
        <div className="pointer-events-auto fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="app-alert-dialog-title"
            className="w-full max-w-sm rounded-2xl border border-white/20 bg-slate-900 p-5 shadow-[0_24px_60px_rgba(2,6,23,0.65)]"
          >
            <h3 id="app-alert-dialog-title" className="text-base font-semibold text-white">
              알림
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-200">{mapError}</p>
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setMapError(null)}
                className="rounded-xl bg-orange-500 px-5 py-2 text-sm font-semibold text-white transition hover:bg-orange-600"
              >
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isSignupModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[60] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/20 bg-slate-900/90 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">회원가입</h3>
                <p className="mt-1 text-xs text-slate-300">
                  아이디, 비밀번호, AI별명, 인증키를 입력해 계정을 생성합니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsSignupModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>

            <form className="mt-4 space-y-2" onSubmit={handleSignupSubmit}>
              <input
                value={signupUsername}
                onChange={(event) => setSignupUsername(event.target.value)}
                placeholder="아이디 (영문/숫자/밑줄 4~20자)"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                type="password"
                value={signupPassword}
                onChange={(event) => setSignupPassword(event.target.value)}
                placeholder="비밀번호 (8자 이상)"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                type="password"
                value={signupPasswordConfirm}
                onChange={(event) => setSignupPasswordConfirm(event.target.value)}
                placeholder="비밀번호 확인"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <input
                  value={signupNickname}
                  onChange={(event) => setSignupNickname(event.target.value)}
                  placeholder="별명 (한글 4~6자)"
                  className="rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
                />
                <button
                  type="button"
                  onClick={requestNicknameSuggestions}
                  disabled={nicknameLoading}
                  className="rounded-lg border border-cyan-300/30 bg-cyan-500/20 px-3 py-2 text-xs font-semibold text-cyan-100 disabled:opacity-60"
                >
                  {nicknameLoading ? "생성 중" : "AI별명 추천"}
                </button>
              </div>
              {nicknameSuggestions.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {nicknameSuggestions.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => setSignupNickname(name)}
                      className={`rounded-full border px-3 py-1 text-xs ${
                        signupNickname === name
                          ? "border-orange-300/40 bg-orange-500/30 text-orange-100"
                          : "border-white/20 bg-slate-800/70 text-slate-200"
                      }`}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              ) : null}
              <input
                value={signupInviteKey}
                onChange={(event) => setSignupInviteKey(event.target.value)}
                placeholder="인증키 (관리자에게 문의)"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />

              {signupError ? (
                <p className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-2 text-xs text-rose-100">
                  {signupError}
                </p>
              ) : null}
              {signupMessage ? (
                <p className="rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-3 py-2 text-xs text-emerald-100">
                  {signupMessage}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={signupLoading}
                className="w-full rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {signupLoading ? "가입 처리 중..." : "회원가입"}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {isLoginModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/20 bg-slate-900/90 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">로그인</h3>
                <p className="mt-1 text-xs text-slate-300">로그인 세션은 기본 1시간 유지됩니다.</p>
              </div>
              <button
                type="button"
                onClick={() => setIsLoginModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>

            <form className="mt-4 space-y-2" onSubmit={handleLoginSubmit}>
              <input
                value={loginUsername}
                onChange={(event) => setLoginUsername(event.target.value)}
                placeholder="아이디"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                type="password"
                value={loginPassword}
                onChange={(event) => setLoginPassword(event.target.value)}
                placeholder="비밀번호"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              {loginError ? (
                <p className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-2 text-xs text-rose-100">
                  {loginError}
                </p>
              ) : null}
              {isLoginLocked ? (
                <button
                  type="button"
                  onClick={() => {
                    setAdminRequestUsername(loginUsername.trim());
                    setAdminRequestNickname("");
                    setAdminRequestError(null);
                    setAdminRequestSuccess(null);
                    setIsAdminRequestModalOpen(true);
                  }}
                  className="w-full rounded-lg border border-amber-300/40 bg-amber-500/20 px-3 py-2 text-sm font-medium text-amber-100"
                >
                  관리자에게 문의 요청
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setIsSignupModalOpen(true);
                  setSignupMessage(null);
                  setSignupError(null);
                }}
                className="w-full rounded-lg border border-white/20 bg-slate-800/70 px-3 py-2 text-sm font-medium text-slate-100"
              >
                회원가입
              </button>
              <button
                type="submit"
                disabled={loginLoading}
                className="w-full rounded-lg bg-cyan-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {loginLoading ? "로그인 처리 중..." : "로그인"}
              </button>
            </form>
          </div>
        </div>
      ) : null}

      {isAdminRequestModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[60] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/20 bg-slate-900/90 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            {(() => {
              const isRequestSubmitted = Boolean(adminRequestSuccess);
              return (
                <>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">관리자 문의 요청</h3>
                <p className="mt-1 text-xs text-slate-300">카테고리: 패스워드초기화</p>
              </div>
              <button
                type="button"
                onClick={() => setIsAdminRequestModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>
            <div className="mt-4 space-y-2">
              <input
                value={adminRequestUsername}
                onChange={(event) => setAdminRequestUsername(event.target.value)}
                placeholder="아이디"
                disabled={isRequestSubmitted}
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                value={adminRequestNickname}
                onChange={(event) => setAdminRequestNickname(event.target.value)}
                placeholder="별명"
                disabled={isRequestSubmitted}
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <select
                value="password_reset"
                disabled
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm text-slate-200 outline-none"
              >
                <option value="password_reset">패스워드초기화</option>
              </select>
              <p className="rounded-lg border border-cyan-300/35 bg-cyan-500/10 px-3 py-2 text-xs leading-relaxed text-cyan-100">
                관리자가 아이디 별명을 확인 후 초기화를 진행합니다.
                <br />
                아이디 별명이 틀린 경우에는 패스워드 초기화가 불가합니다.
                <br />
                패스워드 초기화 후에 초기 비밀번호는{" "}
                <span className="underline">"아이디+1234"</span>입니다.
              </p>
              {adminRequestError ? (
                <p className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-2 text-xs text-rose-100">
                  {adminRequestError}
                </p>
              ) : null}
              {adminRequestSuccess ? (
                <p className="rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-3 py-2 text-xs text-emerald-100">
                  {adminRequestSuccess}
                </p>
              ) : null}
            </div>
            <div className="mt-4 flex justify-end">
              {isRequestSubmitted ? (
                <button
                  type="button"
                  onClick={() => setIsAdminRequestModalOpen(false)}
                  className="rounded-lg border border-white/20 px-3 py-2 text-sm"
                >
                  닫기
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSubmitAdminRequest()}
                  disabled={adminRequestSubmitting}
                  className="rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {adminRequestSubmitting ? "저장 중..." : "저장"}
                </button>
              )}
            </div>
                </>
              );
            })()}
          </div>
        </div>
      ) : null}

      {isAdminRequestListModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[65] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-3xl rounded-2xl border border-white/20 bg-slate-900/95 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">관리자 요청 리스트</h3>
                <p className="mt-1 text-xs text-slate-300">카테고리: 패스워드초기화</p>
              </div>
              <button
                type="button"
                onClick={() => setIsAdminRequestListModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>
            <div className="mt-4 max-h-[50vh] overflow-y-auto rounded-lg border border-white/10">
              {adminRequestListLoading ? (
                <p className="p-3 text-sm text-slate-300">불러오는 중...</p>
              ) : adminRequestListError ? (
                <p className="p-3 text-sm text-rose-300">{adminRequestListError}</p>
              ) : adminRequests.length === 0 ? (
                <p className="p-3 text-sm text-slate-300">등록된 관리자 요청이 없습니다.</p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-slate-800/80 text-slate-200">
                    <tr>
                      <th className="px-2 py-2 text-left">요청일시</th>
                      <th className="px-2 py-2 text-left">아이디</th>
                      <th className="px-2 py-2 text-left">별명</th>
                      <th className="px-2 py-2 text-left">카테고리</th>
                      <th className="px-2 py-2 text-left">상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminRequests.map((item) => (
                      <tr key={item.id} className="border-t border-white/10 text-slate-100">
                        <td className="px-2 py-2">{new Date(item.createdAt).toLocaleString("ko-KR")}</td>
                        <td className="px-2 py-2">{item.username}</td>
                        <td className="px-2 py-2">{item.nickname}</td>
                        <td className="px-2 py-2">
                          <div className="flex items-center gap-2">
                            <span>{item.category === "password_reset" ? "패스워드초기화" : item.category}</span>
                            <button
                              type="button"
                              onClick={() => void handleProcessPasswordResetRequest(item)}
                              disabled={item.status === "done" || adminRequestProcessingId === item.id}
                              className="rounded border border-amber-300/50 bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-amber-100 disabled:opacity-45"
                            >
                              {adminRequestProcessingId === item.id ? "처리중..." : "초기화"}
                            </button>
                          </div>
                        </td>
                        <td className="px-2 py-2">{item.status === "pending" ? "대기" : "완료"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {isStatsModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[72] hidden items-center justify-center bg-slate-950/65 p-6 backdrop-blur-sm md:flex">
          <div className="w-full max-w-4xl rounded-2xl border border-white/20 bg-slate-900/95 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">통계</h3>
                <p className="mt-1 text-xs text-slate-300">식당 등록/한줄평 작성 TOP 10</p>
              </div>
              <button
                type="button"
                onClick={() => setIsStatsModalOpen(false)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs"
              >
                닫기
              </button>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchStats("weekly", 0)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  statsPeriod === "weekly"
                    ? "bg-orange-500 text-white"
                    : "border border-white/20 bg-slate-800/80 text-slate-200"
                }`}
              >
                주간
              </button>
              <button
                type="button"
                onClick={() => void fetchStats("monthly", 0)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  statsPeriod === "monthly"
                    ? "bg-orange-500 text-white"
                    : "border border-white/20 bg-slate-800/80 text-slate-200"
                }`}
              >
                월간
              </button>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-slate-800/60 px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => void fetchStats(statsPeriod, statsShift - 1)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs text-slate-200"
              >
                {statsPeriod === "weekly" ? "전주" : "전월"}
              </button>
              <span className="min-w-[120px] text-center text-xs font-semibold text-slate-100">
                {statsPeriodLabel || "-"}
              </span>
              <button
                type="button"
                onClick={() => void fetchStats(statsPeriod, statsShift + 1)}
                className="rounded-md border border-white/20 px-2 py-1 text-xs text-slate-200"
              >
                {statsPeriod === "weekly" ? "다음주" : "다음월"}
              </button>
              </div>
            </div>
            {statsLoading ? (
              <p className="mt-4 text-sm text-slate-300">통계를 불러오는 중...</p>
            ) : statsError ? (
              <p className="mt-4 text-sm text-rose-300">{statsError}</p>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-4">
                {([
                  { title: "식당 등록 TOP 10", rows: statsData?.registeredTop ?? [] },
                  { title: "한줄평 작성 TOP 10", rows: statsData?.reviewTop ?? [] },
                ] as const).map((section) => {
                  const maxCount = Math.max(1, ...section.rows.map((row) => row.count));
                  return (
                    <div key={section.title} className="rounded-xl border border-white/10 bg-slate-800/50 p-3">
                      <p className="mb-2 text-sm font-semibold text-slate-100">{section.title}</p>
                      <div className="space-y-1.5">
                        {section.rows.length === 0 ? (
                          <p className="text-xs text-slate-400">집계 데이터가 없습니다.</p>
                        ) : (
                          section.rows.map((row) => (
                            <div key={`${section.title}-${row.rank}-${row.nickname}`} className="text-xs">
                              <div className="mb-0.5 flex items-center justify-between gap-2 text-slate-200">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="w-5 text-right text-slate-300">{row.rank}</span>
                                  <span>{getRankCrown(row.rank)}</span>
                                  <span className="truncate">{row.nickname}</span>
                                </div>
                                <span className="shrink-0 font-semibold">{row.count}</span>
                              </div>
                              <div className="h-2 rounded-full bg-slate-700/70">
                                <div
                                  className="h-2 rounded-full bg-cyan-400/90"
                                  style={{ width: `${Math.max(8, (row.count / maxCount) * 100)}%` }}
                                />
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {isForcePasswordResetModalOpen ? (
        <div className="pointer-events-auto absolute inset-0 z-[75] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-amber-300/45 bg-slate-900/95 p-5 shadow-[0_20px_50px_rgba(2,6,23,0.6)]">
            <div>
              <h3 className="text-lg font-semibold text-amber-100">비밀번호 재설정 필요</h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-200">
                계정 잠금 해제 후 최초 로그인 상태입니다. 보안을 위해 비밀번호를 즉시 변경해야
                서비스를 이용할 수 있습니다.
              </p>
            </div>
            <div className="mt-4 space-y-2">
              <input
                type="password"
                value={forcePasswordCurrent}
                onChange={(event) => setForcePasswordCurrent(event.target.value)}
                placeholder="현재 비밀번호 (초기값: 아이디+1234)"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                type="password"
                value={forcePasswordNew}
                onChange={(event) => setForcePasswordNew(event.target.value)}
                placeholder="새 비밀번호 (8자 이상)"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              <input
                type="password"
                value={forcePasswordConfirm}
                onChange={(event) => setForcePasswordConfirm(event.target.value)}
                placeholder="새 비밀번호 확인"
                className="w-full rounded-lg border border-white/15 bg-slate-800/70 px-3 py-2 text-sm outline-none"
              />
              {forcePasswordError ? (
                <p className="rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-2 text-xs text-rose-100">
                  {forcePasswordError}
                </p>
              ) : null}
              {forcePasswordSuccess ? (
                <p className="rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-3 py-2 text-xs text-emerald-100">
                  {forcePasswordSuccess}
                </p>
              ) : null}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => void handleForcePasswordReset()}
                disabled={forcePasswordLoading}
                className="rounded-lg bg-orange-500 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {forcePasswordLoading ? "변경 중..." : "비밀번호 변경"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <section
        className={`pointer-events-auto absolute inset-x-0 bottom-0 z-30 overflow-hidden rounded-t-3xl border-t border-white/15 bg-slate-900/90 text-[11px] backdrop-blur md:hidden ${
          isMobileListCollapsed ? "h-[46px] p-2" : "max-h-[56vh] p-3"
        }`}
        style={{
          bottom: "env(safe-area-inset-bottom)",
          paddingBottom:
            isMobileListCollapsed
              ? "max(0.5rem, env(safe-area-inset-bottom))"
              : "max(0.75rem, env(safe-area-inset-bottom))",
        }}
      >
        <div className="mb-3 flex justify-center">
          <button
            type="button"
            onClick={() => setIsMobileListCollapsed((prev) => !prev)}
            className="px-2 py-0.5 text-[11px] font-semibold text-slate-300"
          >
            {isMobileListCollapsed ? "펼치기 ▲" : "접기 ▼"}
          </button>
        </div>
        {!isMobileListCollapsed ? (
        <>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPanelView("list")}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                panelView === "list"
                  ? "bg-orange-500 text-white shadow-[0_8px_24px_rgba(249,115,22,0.35)]"
                  : "border border-white/10 bg-slate-800/75 text-slate-300"
              }`}
            >
              리스트
            </button>
            <button
              type="button"
              onClick={() => setPanelView("detail")}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                panelView === "detail"
                  ? "bg-orange-500 text-white shadow-[0_8px_24px_rgba(249,115,22,0.35)]"
                  : "border border-white/10 bg-slate-800/75 text-slate-300"
              }`}
            >
              상세
            </button>
          </div>
          {panelView === "list" ? (
            <div className="flex items-center gap-1">
              <span className="text-[10px] text-slate-300">정렬</span>
              <select
                value={restaurantSortOption}
                onChange={(event) => setRestaurantSortOption(event.target.value as RestaurantSortOption)}
                className="rounded-md border border-white/20 bg-slate-800/85 px-2 py-1 text-[10px] text-slate-100 outline-none"
              >
                <option value="rating_desc">평점 높은 순</option>
                <option value="distance_asc">가까운 거리순</option>
                <option value="name_asc">이름 순서</option>
                <option value="name_desc">이름 역순</option>
              </select>
            </div>
          ) : null}
        </div>

        {panelView === "list" && (
          <div className="h-[40vh] space-y-2 overflow-y-auto pr-1">
            <div className="rounded-xl border border-white/10 bg-slate-800/45 p-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <p className="text-[11px] font-semibold text-slate-200">카테고리 선택</p>
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryFilters([])}
                    className="rounded-md border border-white/20 px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    모두해제
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setIsCategoryFilterExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-200"
                >
                  <span>{isCategoryFilterExpanded ? "접기" : "열기"}</span>
                  <span className={`inline-block transition-transform ${isCategoryFilterExpanded ? "rotate-180" : ""}`}>
                    ▼
                  </span>
                </button>
              </div>
              {isCategoryFilterExpanded ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {visibleCategoryOptions.map((category) => {
                    const selected = selectedCategoryFilters.includes(category);
                    return (
                      <button
                        key={category}
                        type="button"
                        onClick={() =>
                          setSelectedCategoryFilters((prev) =>
                            prev.includes(category)
                              ? prev.filter((item) => item !== category)
                              : [...prev, category],
                          )
                        }
                        className={`rounded-full border px-2 py-1 text-[10px] font-semibold transition ${
                          selected
                            ? "border-orange-300/60 bg-orange-500/30 text-orange-100"
                            : "border-white/20 bg-slate-700/70 text-slate-200"
                        }`}
                      >
                        {category}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            {sortedVisibleRegisteredRestaurants.length > 0 ? (
              <p className="px-1 text-[11px] font-semibold text-emerald-300">등록된 맛집</p>
            ) : null}
            {sortedVisibleRegisteredRestaurants.map((restaurant) => (
              (() => {
                const info = getDisplayInfo(restaurant);
                const primaryMenu = getPrimaryMainMenu(restaurant);
                const distanceLabel = getStraightDistanceLabel(restaurant);
                return (
              <button
                key={restaurant.id}
                type="button"
                onClick={() => handleSearchResultSelectForRegister(restaurant)}
                className="w-full rounded-xl border border-white/10 bg-slate-800 p-3 text-left"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold">
                      {restaurant.name} / {primaryMenu}
                    </p>
                    <p className="mt-1 truncate text-[11px] text-slate-300">
                      {restaurant.category} · {info.discount} · {distanceLabel}
                    </p>
                  </div>
                  <div className="shrink-0 rounded-md border border-cyan-300/60 bg-slate-700/80 px-2 py-1 text-xs font-bold text-cyan-100">
                    ★ {info.rating > 0 ? Number(info.rating).toFixed(1) : "0.0"}
                  </div>
                </div>
              </button>
                );
              })()
            ))}
            {sortedVisibleKakaoRestaurants.length > 0 ? (
              <p className="px-1 pt-1 text-[11px] font-semibold text-cyan-300">
                {searchMode === "recommend" ? "AI 추천" : "카카오 검색 결과"}
              </p>
            ) : null}
            {sortedVisibleKakaoRestaurants.map((restaurant) => (
              (() => {
                const info = getDisplayInfo(restaurant);
                const primaryMenu = getPrimaryMainMenu(restaurant);
                const distanceLabel = getStraightDistanceLabel(restaurant);
                return (
              <button
                key={restaurant.id}
                type="button"
                onClick={() => handleSearchResultSelectForRegister(restaurant)}
                className="w-full rounded-xl border border-white/10 bg-slate-800 p-3 text-left"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold">
                      {restaurant.name} / {primaryMenu}
                    </p>
                    <p className="mt-1 truncate text-[11px] text-slate-300">
                      {restaurant.category} · {info.discount} · {distanceLabel}
                    </p>
                  </div>
                  <div className="shrink-0 rounded-md border border-cyan-300/60 bg-slate-700/80 px-2 py-1 text-xs font-bold text-cyan-100">
                    ★ {info.rating > 0 ? Number(info.rating).toFixed(1) : "0.0"}
                  </div>
                </div>
              </button>
                );
              })()
            ))}
            {visibleRestaurantResults.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-slate-800 p-3 text-sm text-slate-300">
                {restaurantResults.length > 0
                  ? "현재 지도 범위에 표시할 식당이 없습니다."
                  : "검색 결과가 없습니다."}
              </div>
            ) : null}
            {searchMode === "recommend" && recommendReasonLines.length > 0 ? (
              <div className="flex items-start gap-2 rounded-xl border border-cyan-200/30 bg-cyan-500/10 p-3 text-cyan-100">
                <div
                  className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-cyan-200/40 bg-cyan-400/20 text-xs"
                  aria-label="AI 추천"
                  title="AI 추천"
                >
                  🤖
                </div>
                <div className="relative flex-1 rounded-xl border border-cyan-200/35 bg-slate-900/45 px-3 py-2 text-[11px] leading-relaxed">
                  <span className="absolute -left-1 top-2 h-2 w-2 rotate-45 border-b border-l border-cyan-200/35 bg-slate-900/45" />
                  {recommendReasonLines.join(" ")}
                </div>
              </div>
            ) : null}
          </div>
        )}

        {panelView === "detail" && selectedRestaurant && (
          <div className="max-h-[38vh] overflow-y-auto rounded-xl border border-white/10 bg-slate-800 p-3">
            {(() => {
              const info = getDisplayInfo(selectedRestaurant);
              return (
                <>
            <div className="flex items-stretch justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-xs font-semibold">{selectedRestaurant.name}</p>
                  {isRegisteredRestaurant ? (
                    <button
                      type="button"
                      onClick={() => void openRestaurantEditModal()}
                      className="shrink-0 rounded border border-white/20 px-1.5 py-0.5 text-[10px] text-slate-200"
                    >
                      수정
                    </button>
                  ) : null}
                  {isAdmin && selectedRestaurant.isHidden ? (
                    <span className="shrink-0 rounded-full border border-amber-300/60 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-100">
                      미표시
                    </span>
                  ) : null}
                </div>
                <p className="truncate text-slate-300">
                  {selectedRestaurant.category}
                  {selectedRestaurant.registeredBaseLabel
                    ? ` · ${selectedRestaurant.registeredBaseLabel} 기준${
                        selectedRestaurant.baseDistanceKm !== null &&
                        selectedRestaurant.baseDistanceKm !== undefined
                          ? ` 직선거리 ${selectedRestaurant.baseDistanceKm.toFixed(3)}km`
                          : ""
                      }`
                    : ""}
                </p>
                <p className="truncate text-slate-200">
                  {selectedMainMenus.length > 0
                    ? `메뉴: ${(isMainMenuExpanded ? selectedMainMenus : selectedMainMenus.slice(0, 3)).join(", ")}`
                    : "메뉴: 메뉴 미등록"}
                </p>
                <p className="truncate text-emerald-300">
                  할인정보: {restaurantReviewState ? restaurantReviewState.discountInfoSummary : "-"}
                </p>
              </div>
              {isRegisteredRestaurant ? (
                <div className="shrink-0 self-stretch">
                  <div className="flex h-full min-h-[76px] w-[74px] flex-col items-center justify-center rounded-md border border-cyan-300/60 bg-slate-700/80 px-1 text-cyan-100">
                    <span className="text-[9px] leading-none">
                      {renderAverageStars(restaurantReviewState?.averageRating ?? 0)}
                    </span>
                    <span className="mt-1 text-lg font-black leading-none">
                      {restaurantReviewState ? restaurantReviewState.averageRating.toFixed(1) : "-"}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
            {isRegisteredRestaurant ? (
              <>
                {restaurantReviewState && restaurantReviewState.discountHistory.length > 1 ? (
                  <div className="mt-1">
                    <button
                      type="button"
                      onClick={() => setIsDiscountHistoryOpen((prev) => !prev)}
                      className="rounded border border-white/30 bg-slate-700/80 px-1.5 py-0.5 text-[11px] font-semibold"
                      aria-label="할인정보 이력 보기"
                      title="할인정보 이력 보기"
                    >
                      ...
                    </button>
                    {isDiscountHistoryOpen ? (
                      <div className="mt-1 max-h-28 space-y-1 overflow-y-auto rounded border border-white/15 bg-slate-900/75 p-2 text-[11px]">
                        {restaurantReviewState.discountHistory.map((item) => (
                          <div key={item.id} className="rounded border border-white/10 bg-slate-800/70 p-1.5">
                            <p className="font-semibold text-cyan-100">{item.discountInfo}</p>
                            <p className="mt-0.5 text-slate-300">
                              {item.nickname} · {new Date(item.createdAt).toLocaleDateString("ko-KR")}
                            </p>
                          </div>
                        ))}
                        {restaurantReviewState.hasMoreDiscountHistory ? (
                          <p className="text-[10px] text-slate-400">최근 10건만 표시됩니다.</p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <div className="mt-2 rounded-lg border border-white/10 bg-slate-700/60 p-2">
                  {restaurantReviewLoading ? (
                    <p className="text-xs text-slate-300">불러오는 중...</p>
                  ) : restaurantReviewError ? (
                    <p className="text-xs text-rose-300">{restaurantReviewError}</p>
                  ) : restaurantReviewState && restaurantReviewState.reviews.length > 0 ? (
                    <div className="space-y-1">
                      {restaurantReviewState.reviews.map((item) => (
                        <div key={item.id} className="rounded-xl border border-white/10 bg-slate-800/70 p-2">
                          <div className="flex items-start gap-2 text-xs text-slate-200">
                            <div className="w-[80%] min-w-0">
                              <div className="flex items-center gap-1 font-semibold text-cyan-200">
                                <span>{item.nickname}</span>
                                <span>{new Date(item.createdAt).toLocaleDateString("ko-KR")}</span>
                                {item.canEdit ? (
                                  <button
                                    type="button"
                                    onClick={() => handleEditReviewStart(item)}
                                    className="ml-auto text-[10px] leading-none text-cyan-100/90"
                                    aria-label="내 리뷰 수정"
                                    title="내 리뷰 수정"
                                  >
                                    ✏️
                                  </button>
                                ) : null}
                              </div>
                              <p className="mt-1 whitespace-pre-line break-words text-xs text-slate-50">
                                {item.review}
                              </p>
                            </div>
                            <div className="w-[20%] min-w-0 border-l border-white/15 pl-2">
                              <div className="flex flex-col items-end gap-1">
                                <div className="w-full rounded-md border-2 border-cyan-300 bg-slate-700/70 px-2 py-0.5 text-center text-[11px] font-black text-white shadow-[0_0_0_1px_rgba(34,211,238,0.2)]">
                                  ⭐ {item.rating.toFixed(1)}
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-300">등록된 한줄평이 없습니다.</p>
                  )}
                </div>
                {restaurantReviewState && restaurantReviewState.totalPages > 1 ? (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {Array.from({ length: restaurantReviewState.totalPages }).map((_, index) => {
                      const page = index + 1;
                      return (
                        <button
                          key={page}
                          type="button"
                          onClick={() => void fetchRestaurantReviews(selectedRestaurant.id, page)}
                          className={`rounded px-2 py-1 text-xs ${
                            restaurantReviewState.page === page
                              ? "bg-orange-500 text-white"
                              : "border border-white/20 text-slate-200"
                          }`}
                        >
                          {page}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {loggedInUser ? (
                  <div className="mt-2 rounded-lg border border-white/10 bg-slate-700/60 p-2">
                    <button
                      type="button"
                      onClick={() => setIsMobileReviewComposerOpen((prev) => !prev)}
                      className="w-full rounded-md border border-cyan-300/40 bg-cyan-500/20 px-2 py-1.5 text-[11px] font-semibold text-cyan-100"
                    >
                      {isMobileReviewComposerOpen ? "한줄평 등록 닫기" : "한줄평 등록"}
                    </button>
                    {isMobileReviewComposerOpen ? (
                      <div className="mt-2 space-y-2">
                        <p className="text-[11px] font-semibold text-slate-200">내 평점 · 한줄평 저장</p>
                        <select
                          value={ratingInput}
                          onChange={(event) => setRatingInput(event.target.value)}
                          className="w-full rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-[11px] outline-none"
                        >
                          <option value="1">★ 1</option>
                          <option value="2">★★ 2</option>
                          <option value="3">★★★ 3</option>
                          <option value="4">★★★★ 4</option>
                          <option value="5">★★★★★ 5</option>
                        </select>
                        <input
                          type="text"
                          value={reviewInput}
                          onChange={(event) => setReviewInput(event.target.value)}
                          placeholder="내 한줄평"
                          className="w-full rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-[11px] outline-none"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void handleSaveMyReview()}
                            className="flex-1 rounded-md bg-orange-500 px-2 py-1 text-[11px] font-semibold"
                          >
                            {editingReviewId ? "내 평점 한줄평 수정" : "내 평점 한줄평 저장"}
                          </button>
                          {editingReviewId ? (
                            <button
                              type="button"
                              onClick={() => void handleDeleteMyReview(editingReviewId)}
                              className="rounded-md border border-rose-300/40 px-2 py-1 text-[11px] font-semibold text-rose-200"
                            >
                              삭제
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="mt-2 rounded-lg border border-cyan-300/30 bg-cyan-500/20 px-2 py-2 text-xs text-cyan-100">
                    로그인하면 내 평점과 한줄평을 등록할 수 있습니다.
                  </p>
                )}
              </>
            ) : (
              <>
                {/* 평점/할인 기본표시는 외부 평점 연동 전까지 숨김 처리 */}
                <>
                  <select
                    value={ratingInput}
                    onChange={(event) => setRatingInput(event.target.value)}
                    className="mt-2 w-full rounded-lg border border-white/15 bg-slate-700/70 px-2 py-2 text-[11px] outline-none"
                  >
                    <option value="1">★ 1</option>
                    <option value="2">★★ 2</option>
                    <option value="3">★★★ 3</option>
                    <option value="4">★★★★ 4</option>
                    <option value="5">★★★★★ 5</option>
                  </select>
                  <select
                    value={searchCategoryInput}
                    onChange={(event) => setSearchCategoryInput(event.target.value)}
                    className="mt-2 w-full rounded-lg border border-white/15 bg-slate-700/70 px-2 py-2 text-[11px] outline-none"
                  >
                    {PRIMARY_CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {category}
                      </option>
                    ))}
                  </select>
                  {isOtherCategory(searchCategoryInput) ? (
                    <input
                      type="text"
                      value={searchCategoryCustomInput}
                      onChange={(event) => setSearchCategoryCustomInput(event.target.value)}
                      placeholder="기타 종류 입력"
                      className="mt-2 w-full rounded-lg border border-white/15 bg-slate-700/70 px-2 py-2 text-[11px] outline-none"
                    />
                  ) : null}
                  <input
                    type="text"
                    value={searchMainMenuInput}
                    onChange={(event) => setSearchMainMenuInput(event.target.value)}
                    placeholder="대표 메뉴"
                    className="mt-2 w-full rounded-lg border border-white/15 bg-slate-700/70 px-2 py-2 text-[11px] outline-none"
                  />
                  <input
                    type="text"
                    value={discountInput}
                    onChange={(event) => setDiscountInput(event.target.value)}
                    placeholder="할인 정보 (선택)"
                    className="mt-2 w-full rounded-lg border border-white/15 bg-slate-700/70 px-2 py-2 text-[11px] outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setIsMobileReviewComposerOpen((prev) => !prev)}
                    className="mt-2 w-full rounded-md border border-cyan-300/40 bg-cyan-500/20 px-2 py-1.5 text-[11px] font-semibold text-cyan-100"
                  >
                    {isMobileReviewComposerOpen ? "한줄평 등록 닫기" : "한줄평 등록"}
                  </button>
                  {isMobileReviewComposerOpen ? (
                    <>
                      <input
                        type="text"
                        value={reviewInput}
                        onChange={(event) => setReviewInput(event.target.value)}
                        placeholder="한줄평"
                        className="mt-2 w-full rounded-lg border border-white/15 bg-slate-700/70 px-2 py-2 text-[11px] outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleSaveNote}
                        className="mt-2 rounded-md bg-orange-500 px-2 py-1 text-[11px] font-semibold"
                      >
                        저장
                      </button>
                    </>
                  ) : null}
                </>
              </>
            )}
                </>
              );
            })()}
          </div>
        )}

        {panelView === "filter" && loggedInUser && (
          <div className="max-h-[38vh] space-y-2 overflow-y-auto pr-1">
            <p className="text-xs text-slate-300">
              등록모드 ON 상태에서 지도 위치를 누른 뒤 아래 내용을 입력해 저장하세요.
            </p>
            <input
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              placeholder="식당명"
              className="w-full rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={createCategory}
                onChange={(event) => setCreateCategory(event.target.value)}
                className="rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
              >
                {PRIMARY_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
              <input
                value={createMainMenu}
                onChange={(event) => setCreateMainMenu(event.target.value)}
                placeholder="주요메뉴"
                className="rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
              />
            </div>
            {isOtherCategory(createCategory) ? (
              <input
                value={createCategoryCustom}
                onChange={(event) => setCreateCategoryCustom(event.target.value)}
                placeholder="기타 종류 입력"
                className="w-full rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
              />
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <input
                value={createRating}
                onChange={(event) => setCreateRating(event.target.value)}
                type="number"
                min={0}
                max={5}
                step={1}
                placeholder="평점"
                className="rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
              />
            </div>
            <input
              value={createDiscount}
              onChange={(event) => setCreateDiscount(event.target.value)}
              placeholder="할인 정보"
              className="w-full rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
            />
            <input
              type="text"
              value={createReview}
              onChange={(event) => setCreateReview(event.target.value)}
              placeholder="한줄평"
              className="w-full rounded-lg border border-white/15 bg-slate-800 px-2 py-2 text-xs outline-none"
            />
            {createFormError ? (
              <p className="text-xs text-rose-300">{createFormError}</p>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  closeCreateForm();
                  setIsRegisterMode(false);
                  setPanelView("list");
                }}
                className="w-full rounded-lg border border-white/25 bg-slate-700/85 px-2 py-2 text-xs font-semibold text-slate-100"
              >
                취소
              </button>
              <button
                type="button"
                onClick={saveRestaurantFromPending}
                className="w-full rounded-lg bg-orange-500 px-2 py-2 text-xs font-semibold"
              >
                위치 기반 등록 저장
              </button>
            </div>
          </div>
        )}
        </>
        ) : null}
      </section>
    </main>
  );
}
