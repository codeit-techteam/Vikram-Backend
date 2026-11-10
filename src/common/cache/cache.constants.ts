export const CACHE_TTL = {
  HOME: 60,
  CMS_HOME: 60,
  CATEGORIES: 600,
  CATEGORY_DETAIL: 600,
  /** Brand / subcategory rails move only when Admin publishes catalog changes. */
  CATEGORY_FACETS: 300,
  PRODUCTS: 300,
  PRODUCT_DETAIL: 300,
  OFFERS: 300,
  BANNERS: 60,
  VIDEOS: 600,
  NOTIFICATIONS: 120,
  NOTIFICATION_UNREAD: 300,
  SEARCH: 180,
  SEARCH_POPULAR: 600,
  SEARCH_SUGGESTIONS: 300,
  SEARCH_TRENDING: 600,
  CART: 300,
  WISHLIST: 600,
  /** Brief — payment/delivery status must not stick; socket/focus refresh fills gaps. */
  ORDERS: 60,
  PROFILE: 600,
  SITES: 600,
  REVIEWS: 300,
  SUPPORT: 180,
  MEMBERSHIP: 300,
  LOYALTY: 120,
  BULK: 180,
  /** Form options track catalog categories; long TTL + invalidate on category writes. */
  BULK_FORM_CONFIG: 600,
  TESTIMONIALS: 600,
  EMERGENCY: 180,
  ADS: 600,
  PROMOTIONS: 600,
  HOME_SECTIONS: 600,
  /** Street layout barely changes; long TTLs are what keep the Google bill flat. */
  GEOCODE_REVERSE: 86_400,
  GEOCODE_FORWARD: 86_400,
  GEOCODE_AUTOCOMPLETE: 21_600,
  GEOCODE_PLACE: 2_592_000,
} as const;

export const CACHE_KEYS = {
  HOME: 'home:default',
  CMS_HOME: 'cms:home',
  CMS_BANNERS: 'cms:banners',
  CMS_ADS: 'cms:ads',
  CMS_TESTIMONIALS: 'cms:testimonials',
  CMS_PROMOTIONS: 'cms:promotions',
  CMS_HOME_SECTIONS: 'cms:home-sections',
  CMS_DELIVERY_PROMOTIONS: 'cms:delivery-promotions',
  CMS_DELIVERY_PROMOTIONS_CUSTOMER: (customerId: string) =>
    `cms:delivery-promotions:customer:${customerId}`,
  CATEGORIES: 'categories',
  CATEGORIES_FEATURED: 'categories:featured',
  CATEGORIES_TOP: 'categories:top',
  CATEGORY: (slug: string) => `category:${slug}`,
  CATEGORY_FACETS: (slug: string) => `category:${slug}:facets`,
  PRODUCTS_PAGE: (page: number) => `products:page:${page}`,
  PRODUCTS: (hash: string) => `products:${hash}`,
  PRODUCTS_HOME: (hubId?: string, limit?: number) =>
    `products:home:${hubId ?? 'default'}:${limit ?? 10}`,
  PRODUCT: (slug: string) => `product:${slug}`,
  OFFERS: 'offers',
  OFFERS_FEATURED: 'offers:featured',
  OFFER: (slug: string) => `offer:${slug}`,
  BANNERS: (placement?: string) =>
    placement ? `banners:${placement}` : 'banners',
  VIDEOS: (placement?: string) =>
    placement ? `videos:${placement}` : 'videos',
  NOTIFICATIONS: (customerId?: string) =>
    customerId ? `notifications:${customerId}` : 'notifications:global',
  NOTIFICATION_UNREAD: (customerId: string) =>
    `notification:customer:${customerId}:count`,
  SEARCH: (hash: string) => `search:${hash}`,
  SEARCH_POPULAR: 'search:popular',
  SEARCH_SUGGESTIONS: (q: string) => `search:suggestions:${q}`,
  SEARCH_TRENDING: 'search:trending',
  CART: (customerId: string) => `cart:${customerId}`,
  WISHLIST: (customerId: string) => `wishlist:${customerId}`,
  ORDERS: (customerId: string) => `orders:${customerId}`,
  ORDER_DETAIL: (customerId: string, orderId: string) =>
    `orders:${customerId}:${orderId}`,
  PROFILE: (customerId: string) => `profile:${customerId}`,
  SITES: (customerId: string) => `sites:${customerId}`,
  CURRENT_SITE: (customerId: string) => `sites:${customerId}:primary`,
  PRODUCT_REVIEWS: (productId: string) => `reviews:product:${productId}`,
  SUPPORT: (customerId: string) => `support:${customerId}`,
  MEMBERSHIP: (customerId: string) => `membership:${customerId}`,
  MEMBERSHIP_PLANS: 'membership:plans',
  LOYALTY: (customerId: string) => `loyalty:${customerId}`,
  BULK: (customerId: string) => `bulk:${customerId}`,
  BULK_DETAIL: (customerId: string, id: string) => `bulk:${customerId}:${id}`,
  BULK_FORM_CONFIG: 'bulk:form-config',
  TESTIMONIALS: 'testimonials:published',
  GEOCODE_REVERSE: (lat: string, lng: string) => `geocode:reverse:${lat},${lng}`,
  GEOCODE_FORWARD: (query: string) => `geocode:forward:${query}`,
  GEOCODE_AUTOCOMPLETE: (query: string) => `geocode:autocomplete:${query}`,
  GEOCODE_PLACE: (placeId: string) => `geocode:place:${placeId}`,
} as const;

export const CACHE_PATTERNS = {
  HOME: 'home:*',
  CMS: 'cms:*',
  CATEGORIES: 'categor*',
  /** Derived from product rows, so product writes must clear these too. */
  CATEGORY_FACETS: 'category:*:facets',
  PRODUCTS: 'product*',
  OFFERS: 'offer*',
  BANNERS: 'banners*',
  VIDEOS: 'videos*',
  NOTIFICATIONS: 'notification*',
  SEARCH: 'search:*',
  CART: 'cart:*',
  WISHLIST: 'wishlist:*',
  ORDERS: (customerId?: string) =>
    customerId ? `orders:${customerId}*` : 'orders:*',
  PROFILE: (customerId?: string) =>
    customerId ? `profile:${customerId}*` : 'profile:*',
  SITES: (customerId?: string) =>
    customerId ? `sites:${customerId}*` : 'sites:*',
  REVIEWS: 'reviews:*',
  SUPPORT: (customerId?: string) =>
    customerId ? `support:${customerId}*` : 'support:*',
  MEMBERSHIP: (customerId?: string) =>
    customerId ? `membership:${customerId}*` : 'membership:*',
  LOYALTY: (customerId?: string) =>
    customerId ? `loyalty:${customerId}*` : 'loyalty:*',
  BULK: (customerId?: string) =>
    customerId ? `bulk:${customerId}*` : 'bulk:*',
  TESTIMONIALS: 'testimonials:*',
} as const;
