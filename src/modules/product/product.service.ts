import { Injectable, NotFoundException } from '@nestjs/common';
import { EntityStatus, Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { CacheService } from '../../common/cache/cache.service';
import { CACHE_KEYS, CACHE_TTL } from '../../common/cache/cache.constants';
import {
  buildPaginationMeta,
  SortOrder,
} from '../../common/dto/pagination.dto';
import {
  hashQueryParams,
  PRODUCT_ACTIVE_WHERE,
} from '../../common/utils/prisma.util';
import {
  normalizeMediaUrl,
  normalizeMediaUrlList,
  pickPreferredMediaUrl,
} from '../../common/utils/media-url';
import { CoverageService } from '../coverage/coverage.service';
import { DeliveryService } from '../delivery/delivery.service';
import { parseAllowedVehicleTypes } from '../delivery/engine/delivery-load.service';
import type { ProductLogisticsSnapshot } from '../delivery/engine/delivery-load.types';
import type { DeliveryEtaCalculationResult } from '../delivery/engine/delivery-eta.logic';
import {
  displayBrickGrade,
  displayBrickProductType,
  normalizeBrickGrade,
  normalizeBrickProductType,
} from '../catalog/catalog.constants';
import {
  normalizeBulkLabel,
  normalizeCatalogUnit,
} from '../catalog/catalog-display';
import { buildProductSearchClause } from '../catalog/product-search.where';
import { calculateDiscount } from '../../common/shopping/pricing.util';
import {
  customerDescriptionLooksUnsafe,
  htmlToPlainText,
  parseCatalogCommerceMeta,
} from '../../common/shopping/catalog-commerce-meta.util';
import { hydrateMissingVariantsFromCommerceMeta } from '../../common/shopping/product-variant-hydrate';
import { normalizeAttributesMap } from '../../common/shopping/product-variant.constants';
import type {
  CategoryFacetsResponseDto,
  CategoryFacetValueDto,
} from '../category/dto/category-facets.dto';
import { ProductQueryDto } from './dto/product-query.dto';
import {
  BulkPricingTierDto,
  ProductListResponseDto,
  ProductResponseDto,
  ProductVariantResponseDto,
} from './dto/product-response.dto';

const PRODUCT_LIST_INCLUDE = {
  category: {
    select: {
      id: true,
      slug: true,
      name: true,
      parentId: true,
      parent: { select: { id: true, slug: true, name: true } },
    },
  },
  images: {
    where: { deletedAt: null },
    orderBy: [{ isPrimary: 'desc' as const }, { displayOrder: 'asc' as const }],
    // List cards only need the primary/thumbnail image.
    take: 1,
  },
  // List cards use product-level price; detail loads the full variant set.
  variants: {
    where: { deletedAt: null, isActive: true },
    orderBy: { displayOrder: 'asc' as const },
    take: 1,
    select: {
      id: true,
      attribute: true,
      value: true,
      attributes: true,
      label: true,
      displayUnit: true,
      size: true,
      sizeUnit: true,
      sku: true,
      price: true,
      mrp: true,
      bulkPrice: true,
      stock: true,
      inStock: true,
      isActive: true,
      imageUrl: true,
      displayOrder: true,
    },
  },
} satisfies Prisma.ProductInclude;

const PRODUCT_DETAIL_INCLUDE = {
  category: {
    select: {
      id: true,
      slug: true,
      name: true,
      parentId: true,
      parent: { select: { id: true, slug: true, name: true } },
    },
  },
  images: {
    where: { deletedAt: null },
    orderBy: [{ isPrimary: 'desc' as const }, { displayOrder: 'asc' as const }],
  },
  variants: {
    where: { deletedAt: null, isActive: true },
    orderBy: { displayOrder: 'asc' as const },
  },
} satisfies Prisma.ProductInclude;

type BulkTierRaw = { minQty?: number; price?: number; label?: string | null };

@Injectable()
export class ProductService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly coverageService: CoverageService,
    private readonly deliveryService: DeliveryService,
  ) {}

  async findAll(query: ProductQueryDto): Promise<ProductListResponseDto> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    let hubId = query.hubId;
    let distanceKm: number | null = null;

    if (query.latitude != null && query.longitude != null) {
      try {
        const hub = await this.coverageService.findNearestHub({
          latitude: query.latitude,
          longitude: query.longitude,
          pincode: query.pincode,
        });
        if (hub?.inCoverage) {
          hubId = hubId ?? hub.id;
          distanceKm = hub.distanceKm;
        }
      } catch {
        // Catalog listing still works without a coverage match.
      }
    }

    const isDefaultList = this.isDefaultProductListQuery(query, page, limit);
    const cacheKey = isDefaultList
      ? CACHE_KEYS.PRODUCTS_PAGE(page)
      : CACHE_KEYS.PRODUCTS(
          hashQueryParams({ ...query, page, limit, hubId, distanceKm }),
        );

    const cached = await this.cache.get<ProductListResponseDto>(cacheKey);
    if (cached && !this.isStaleCustomerCatalog(cached.items)) return cached;

    const where = this.buildWhereClause(query);
    const orderBy = this.buildOrderBy(query);

    const [total, products] = await this.prisma.$transaction([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: PRODUCT_LIST_INCLUDE,
      }),
    ]);

    const productIds = products.map((p) => p.id);
    const [stockMap, hubInvMap, etaMap] = await Promise.all([
      this.getStockMap(productIds, hubId),
      this.getHubInventoryMap(productIds, hubId),
      this.catalogEtaMap(products, distanceKm),
    ]);

    // Skip variant hydrate-on-read for list — that path can WRITE missing
    // variants and re-query, which stalls category screens. Detail still hydrates.
    const result: ProductListResponseDto = {
      items: products.map((p) =>
        this.mapProduct(
          p,
          false,
          stockMap.get(p.id),
          hubInvMap.get(p.id),
          etaMap.get(p.id),
          { leanList: true },
        ),
      ),
      meta: buildPaginationMeta(page, limit, total),
    };

    await this.cache.set(cacheKey, result, CACHE_TTL.PRODUCTS);
    return result;
  }

  async findByCategoryIdOrSlug(
    idOrSlug: string,
    query: ProductQueryDto,
  ): Promise<ProductListResponseDto> {
    const category = await this.resolveCategory(idOrSlug);

    return this.findAll({
      ...query,
      category: category.slug,
      categoryId: category.id,
    });
  }

  /**
   * Navigation facets for a category screen (brand rail, subcategory rail,
   * grade / type chips, price bounds).
   *
   * Everything is aggregated from live product rows, so the customer app never
   * needs a hardcoded brand list: publish a product under a new brand in Admin
   * and it shows up here on the next cache cycle.
   */
  async getCategoryFacets(
    idOrSlug: string,
  ): Promise<CategoryFacetsResponseDto> {
    const category = await this.resolveCategory(idOrSlug);

    const cacheKey = CACHE_KEYS.CATEGORY_FACETS(category.slug);
    const cached = await this.cache.get<CategoryFacetsResponseDto>(cacheKey);
    if (cached) return cached;

    const where = this.buildWhereClause({ categoryId: category.id });

    const [
      totalProducts,
      brandGroups,
      productTypeGroups,
      gradeGroups,
      priceAggregate,
      brandLogoRows,
      children,
    ] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.groupBy({
        by: ['brand'],
        where: { ...where, brand: { not: null } },
        _count: true,
        orderBy: { brand: 'asc' },
      }),
      this.prisma.product.groupBy({
        by: ['productType'],
        where: { ...where, productType: { not: null } },
        _count: true,
        orderBy: { productType: 'asc' },
      }),
      this.prisma.product.groupBy({
        by: ['grade'],
        where: { ...where, grade: { not: null } },
        _count: true,
        orderBy: { grade: 'asc' },
      }),
      this.prisma.product.aggregate({
        where,
        _min: { retailPrice: true },
        _max: { retailPrice: true },
      }),
      // One row per brand — prefer an uploaded logo, else the primary pack shot
      // so the customer category rail never falls back to letter monograms.
      this.prisma.product.findMany({
        where: { ...where, brand: { not: null } },
        select: {
          brand: true,
          brandLogoUrl: true,
          updatedAt: true,
          images: {
            where: { deletedAt: null },
            orderBy: [
              { isPrimary: 'desc' },
              { displayOrder: 'asc' },
            ],
            take: 1,
            select: { url: true, type: true },
          },
        },
        distinct: ['brand'],
        orderBy: [{ displayOrder: 'asc' }, { priority: 'desc' }],
      }),
      this.prisma.category.findMany({
        where: { parentId: category.id, deletedAt: null, isVisible: true },
        orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          slug: true,
          name: true,
          imageUrl: true,
          iconUrl: true,
          updatedAt: true,
          _count: { select: { products: { where: PRODUCT_ACTIVE_WHERE } } },
        },
      }),
    ]);

    const logoByBrand = new Map<string, string | null>();
    const productImageByBrand = new Map<string, string | null>();
    for (const row of brandLogoRows) {
      const key = row.brand?.trim().toLowerCase();
      if (!key) continue;

      if (!logoByBrand.has(key) && row.brandLogoUrl) {
        logoByBrand.set(
          key,
          normalizeMediaUrl(row.brandLogoUrl, { updatedAt: row.updatedAt }),
        );
      }

      if (!productImageByBrand.has(key)) {
        const packShot = row.images.find(
          (img) => (img.type ?? 'IMAGE') !== 'VIDEO',
        );
        if (packShot?.url) {
          productImageByBrand.set(
            key,
            normalizeMediaUrl(packShot.url, { updatedAt: row.updatedAt }),
          );
        }
      }
    }

    const brands = this.mergeFacetsByLabel(
      brandGroups.map((row) => ({
        raw: row.brand,
        label: row.brand?.trim() ?? '',
        count: row._count,
      })),
    ).map((facet) => {
      const key = facet.value.toLowerCase();
      return {
        ...facet,
        imageUrl: logoByBrand.get(key) ?? productImageByBrand.get(key) ?? null,
      };
    });

    const productTypes = this.mergeFacetsByLabel(
      productTypeGroups.map((row) => ({
        raw: row.productType,
        label:
          displayBrickProductType(row.productType) ??
          row.productType?.trim() ??
          '',
        count: row._count,
      })),
    );

    const grades = this.mergeFacetsByLabel(
      gradeGroups.map((row) => ({
        raw: row.grade,
        label: displayBrickGrade(row.grade) ?? row.grade?.trim() ?? '',
        count: row._count,
      })),
    );

    const minPrice = Number(priceAggregate._min.retailPrice ?? 0);
    const maxPrice = Number(priceAggregate._max.retailPrice ?? 0);

    const result: CategoryFacetsResponseDto = {
      category: {
        id: category.id,
        slug: category.slug,
        name: category.name,
        nameHi: category.nameHi,
        imageUrl: normalizeMediaUrl(category.imageUrl, {
          updatedAt: category.updatedAt,
        }),
      },
      totalProducts,
      subcategories: children
        .filter((child) => child._count.products > 0)
        .map((child) => ({
          id: child.id,
          value: child.slug,
          label: child.name,
          productCount: child._count.products,
          imageUrl: normalizeMediaUrl(child.imageUrl ?? child.iconUrl, {
            updatedAt: child.updatedAt,
          }),
        })),
      brands,
      productTypes,
      grades,
      priceRange: maxPrice > 0 ? { min: minPrice, max: maxPrice } : null,
    };

    await this.cache.set(cacheKey, result, CACHE_TTL.CATEGORY_FACETS);
    return result;
  }

  /**
   * Brand strings are free text in Admin, so `UltraTech` and `ultratech` can
   * both exist. Fold them into one facet and keep the most-used spelling as the
   * value the app sends back — the `brand` filter matches case-insensitively.
   */
  private mergeFacetsByLabel(
    rows: { raw: string | null; label: string; count: number }[],
  ): CategoryFacetValueDto[] {
    const merged = new Map<
      string,
      { value: string; label: string; productCount: number; topCount: number }
    >();

    for (const row of rows) {
      const label = row.label.trim();
      const value = row.raw?.trim();
      if (!label || !value) continue;

      const key = label.toLowerCase();
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, {
          value,
          label,
          productCount: row.count,
          topCount: row.count,
        });
        continue;
      }
      existing.productCount += row.count;
      if (row.count > existing.topCount) {
        existing.topCount = row.count;
        existing.value = value;
        existing.label = label;
      }
    }

    return Array.from(merged.values())
      .map(({ value, label, productCount }) => ({
        value,
        label,
        productCount,
      }))
      .sort(
        (a, b) =>
          b.productCount - a.productCount || a.label.localeCompare(b.label),
      );
  }

  private async resolveCategory(idOrSlug: string) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        idOrSlug,
      );

    const category = await this.prisma.category.findFirst({
      where: {
        deletedAt: null,
        ...(isUuid
          ? { OR: [{ id: idOrSlug }, { slug: idOrSlug }] }
          : { slug: idOrSlug }),
      },
      select: {
        id: true,
        slug: true,
        name: true,
        nameHi: true,
        imageUrl: true,
        updatedAt: true,
      },
    });

    if (!category) {
      throw new NotFoundException(`Category "${idOrSlug}" not found`);
    }

    return category;
  }

  async findBySlug(slug: string): Promise<ProductResponseDto> {
    const cacheKey = CACHE_KEYS.PRODUCT(slug);
    const cached = await this.cache.get<ProductResponseDto>(cacheKey);
    if (cached && !this.isStaleCustomerCatalog([cached])) return cached;

    const looksLikeUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        slug,
      );

    const product = await this.prisma.product.findFirst({
      where: {
        ...(looksLikeUuid ? { OR: [{ slug }, { id: slug }] } : { slug }),
        ...PRODUCT_ACTIVE_WHERE,
      },
      include: PRODUCT_DETAIL_INCLUDE,
    });

    if (!product) {
      throw new NotFoundException(`Product "${slug}" not found`);
    }

    const related = await this.prisma.product.findMany({
      where: {
        ...PRODUCT_ACTIVE_WHERE,
        categoryId: product.categoryId,
        id: { not: product.id },
      },
      orderBy: [{ salesCount: 'desc' }, { displayOrder: 'asc' }],
      take: 8,
      include: PRODUCT_LIST_INCLUDE,
    });

    const stockMap = await this.getStockMap([
      product.id,
      ...related.map((p) => p.id),
    ]);
    const hubInvMap = await this.getHubInventoryMap([
      product.id,
      ...related.map((p) => p.id),
    ]);

    const [hydratedProduct, ...hydratedRelated] =
      await this.hydrateCatalogProducts([product, ...related]);

    const result = this.mapProduct(
      hydratedProduct ?? product,
      true,
      stockMap.get(product.id),
      hubInvMap.get(product.id),
    );
    result.relatedProducts = hydratedRelated.map((p) =>
      this.mapProduct(p, true, stockMap.get(p.id), hubInvMap.get(p.id)),
    );

    await this.cache.set(cacheKey, result, CACHE_TTL.PRODUCT_DETAIL);
    return result;
  }

  async countFeatured(): Promise<number> {
    return this.prisma.product.count({
      where: { ...PRODUCT_ACTIVE_WHERE, isFeatured: true },
    });
  }

  async findFeatured(
    limit = 8,
    distanceKm?: number | null,
  ): Promise<ProductResponseDto[]> {
    const products = await this.prisma.product.findMany({
      where: { ...PRODUCT_ACTIVE_WHERE, isFeatured: true },
      orderBy: [{ displayOrder: 'asc' }, { priority: 'desc' }],
      take: limit,
      include: PRODUCT_LIST_INCLUDE,
    });
    const stockMap = await this.getStockMap(products.map((p) => p.id));
    const hubInvMap = await this.getHubInventoryMap(products.map((p) => p.id));
    const etaMap = await this.catalogEtaMap(products, distanceKm);
    return this.mapHydratedProducts(products, stockMap, hubInvMap, etaMap);
  }

  async findBestSelling(limit = 8): Promise<ProductResponseDto[]> {
    const products = await this.prisma.product.findMany({
      where: {
        ...PRODUCT_ACTIVE_WHERE,
        OR: [{ isBestSelling: true }, { salesCount: { gt: 0 } }],
      },
      orderBy: [
        { isBestSelling: 'desc' },
        { salesCount: 'desc' },
        { displayOrder: 'asc' },
      ],
      take: limit,
      include: PRODUCT_LIST_INCLUDE,
    });
    const stockMap = await this.getStockMap(products.map((p) => p.id));
    const hubInvMap = await this.getHubInventoryMap(products.map((p) => p.id));
    return this.mapHydratedProducts(products, stockMap, hubInvMap);
  }

  async findRecommended(limit = 8): Promise<ProductResponseDto[]> {
    const products = await this.prisma.product.findMany({
      where: PRODUCT_ACTIVE_WHERE,
      orderBy: [
        { isFeatured: 'desc' },
        { salesCount: 'desc' },
        { createdAt: 'desc' },
      ],
      take: limit,
      include: PRODUCT_LIST_INCLUDE,
    });
    const stockMap = await this.getStockMap(products.map((p) => p.id));
    const hubInvMap = await this.getHubInventoryMap(products.map((p) => p.id));
    return this.mapHydratedProducts(products, stockMap, hubInvMap);
  }

  async findNewArrivals(
    limit = 8,
    distanceKm?: number | null,
  ): Promise<ProductResponseDto[]> {
    const products = await this.prisma.product.findMany({
      where: this.newArrivalsWhere(),
      orderBy: [{ createdAt: 'desc' }, { displayOrder: 'asc' }],
      take: limit,
      include: PRODUCT_LIST_INCLUDE,
    });
    const stockMap = await this.getStockMap(products.map((p) => p.id));
    const hubInvMap = await this.getHubInventoryMap(products.map((p) => p.id));
    const etaMap = await this.catalogEtaMap(products, distanceKm);
    return this.mapHydratedProducts(products, stockMap, hubInvMap, etaMap);
  }

  /**
   * Popular products near a hub: highest orders with local inventory.
   * Falls back to global best-sellers when hubId is omitted.
   */
  async findPopularNearYou(
    limit = 10,
    hubId?: string,
    distanceKm?: number | null,
  ): Promise<ProductResponseDto[]> {
    const products = await this.prisma.product.findMany({
      where: {
        ...PRODUCT_ACTIVE_WHERE,
        OR: [{ isBestSelling: true }, { salesCount: { gt: 0 } }],
        ...(hubId
          ? {
              hubInventory: {
                some: { hubId, availableQty: { gt: 0 } },
              },
            }
          : {}),
      },
      orderBy: [
        { salesCount: 'desc' },
        { isBestSelling: 'desc' },
        { displayOrder: 'asc' },
      ],
      take: limit,
      include: PRODUCT_LIST_INCLUDE,
    });

    // If hub-scoped query yields too few, backfill with global bestsellers
    if (hubId && products.length < Math.min(4, limit)) {
      const existing = new Set(products.map((p) => p.id));
      const backfill = await this.prisma.product.findMany({
        where: {
          ...PRODUCT_ACTIVE_WHERE,
          OR: [{ isBestSelling: true }, { salesCount: { gt: 0 } }],
          id: { notIn: [...existing] },
        },
        orderBy: [{ salesCount: 'desc' }, { displayOrder: 'asc' }],
        take: limit - products.length,
        include: PRODUCT_LIST_INCLUDE,
      });
      products.push(...backfill);
    }

    const ids = products.map((p) => p.id);
    const stockMap = await this.getStockMap(ids, hubId);
    const hubInvMap = await this.getHubInventoryMap(ids, hubId);
    const etaMap = await this.catalogEtaMap(products, distanceKm);
    return this.mapHydratedProducts(products, stockMap, hubInvMap, etaMap);
  }

  /**
   * Deal products: active offer campaigns, MRP discount, or bulk pricing.
   */
  async findDealProducts(
    limit = 10,
    hubId?: string,
    distanceKm?: number | null,
  ): Promise<ProductResponseDto[]> {
    const now = new Date();
    const products = await this.prisma.product.findMany({
      where: {
        ...PRODUCT_ACTIVE_WHERE,
        OR: [
          {
            offerProducts: {
              some: {
                offer: {
                  deletedAt: null,
                  status: 'ACTIVE',
                  isVisible: true,
                  AND: [
                    { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
                    { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
                  ],
                },
              },
            },
          },
          { showBulkPricing: true },
          { bulkPrice: { not: null } },
          {
            AND: [{ mrp: { not: null } }, { retailPrice: { gt: 0 } }],
          },
        ],
      },
      orderBy: [
        { isFeatured: 'desc' },
        { salesCount: 'desc' },
        { displayOrder: 'asc' },
      ],
      take: Math.min(limit * 3, 60),
      include: PRODUCT_LIST_INCLUDE,
    });

    // Prefer products with a real discount, bulk pricing, or offer link
    const ranked = products
      .map((p) => {
        const mrp = p.mrp != null ? Number(p.mrp) : 0;
        const price = Number(p.retailPrice);
        const hasDiscount = mrp > price && price > 0;
        const hasBulk =
          p.showBulkPricing === true ||
          p.bulkPrice != null ||
          (Array.isArray(p.bulkPricing) &&
            (p.bulkPricing as unknown[]).length > 0);
        const score =
          (hasDiscount ? 3 : 0) +
          (hasBulk ? 2 : 0) +
          (p.isFeatured ? 1 : 0) +
          Math.min(p.salesCount ?? 0, 100) / 100;
        return { product: p, hasDiscount, hasBulk, score };
      })
      .filter((row) => row.hasDiscount || row.hasBulk)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((row) => row.product);

    // If discount/bulk filter is thin, keep top-ranked candidates (incl. campaign links)
    const finalProducts =
      ranked.length >= Math.min(4, limit) ? ranked : products.slice(0, limit);

    const ids = finalProducts.map((p) => p.id);
    const stockMap = await this.getStockMap(ids, hubId);
    const hubInvMap = await this.getHubInventoryMap(ids, hubId);
    const etaMap = await this.catalogEtaMap(finalProducts, distanceKm);
    return this.mapHydratedProducts(finalProducts, stockMap, hubInvMap, etaMap);
  }

  async findHomeProducts(options?: {
    hubId?: string;
    latitude?: number;
    longitude?: number;
    pincode?: string;
    limit?: number;
    section?: 'featured' | 'popular' | 'offers' | 'new';
  }): Promise<{
    featured: ProductResponseDto[];
    popular: ProductResponseDto[];
    offers: ProductResponseDto[];
    recentlyAdded: ProductResponseDto[];
  }> {
    const limit = Math.min(Math.max(options?.limit ?? 10, 8), 12);
    let hubId = options?.hubId;
    let distanceKm: number | null = null;

    if (options?.latitude != null && options?.longitude != null) {
      const hub = await this.coverageService.findNearestHub({
        latitude: options.latitude,
        longitude: options.longitude,
        pincode: options.pincode,
      });
      if (hub?.inCoverage) {
        hubId = hub.id;
        distanceKm = hub.distanceKm;
      }
    }

    const section = options?.section;
    const cacheKey = `${CACHE_KEYS.PRODUCTS_HOME(hubId, limit)}:${section ?? 'all'}:${distanceKm ?? 'na'}`;

    const cached = await this.cache.get<{
      featured: ProductResponseDto[];
      popular: ProductResponseDto[];
      offers: ProductResponseDto[];
      recentlyAdded: ProductResponseDto[];
    }>(cacheKey);
    if (cached && !this.isStaleCustomerCatalog([
      ...cached.featured,
      ...cached.popular,
      ...cached.offers,
      ...cached.recentlyAdded,
    ])) {
      return cached;
    }

    const empty = {
      featured: [] as ProductResponseDto[],
      popular: [] as ProductResponseDto[],
      offers: [] as ProductResponseDto[],
      recentlyAdded: [] as ProductResponseDto[],
    };

    if (section === 'featured') {
      empty.featured = await this.findFeatured(limit, distanceKm);
    } else if (section === 'popular') {
      empty.popular = await this.findPopularNearYou(limit, hubId, distanceKm);
    } else if (section === 'offers') {
      empty.offers = await this.findDealProducts(limit, hubId, distanceKm);
    } else if (section === 'new') {
      empty.recentlyAdded = await this.findNewArrivals(limit, distanceKm);
    } else {
      const [featured, popular, offers, recentlyAdded] = await Promise.all([
        this.findFeatured(limit, distanceKm),
        this.findPopularNearYou(limit, hubId, distanceKm),
        this.findDealProducts(limit, hubId, distanceKm),
        this.findNewArrivals(limit, distanceKm),
      ]);
      empty.featured = featured;
      empty.popular = popular;
      empty.offers = offers;
      empty.recentlyAdded = recentlyAdded;
    }

    await this.cache.set(cacheKey, empty, CACHE_TTL.PRODUCTS);
    return empty;
  }

  private isDefaultProductListQuery(
    query: ProductQueryDto,
    page: number,
    limit: number,
  ): boolean {
    return (
      page >= 1 &&
      limit === 20 &&
      !query.category &&
      !query.categorySlug &&
      !query.categoryId &&
      !query.search &&
      !query.featured &&
      !query.bestSelling &&
      !query.offers &&
      !query.newArrivals &&
      !query.listingType &&
      !query.brand &&
      !query.grade &&
      !query.productType &&
      !query.brickType &&
      !query.status &&
      query.minPrice === undefined &&
      query.maxPrice === undefined &&
      !query.sortBy &&
      query.latitude === undefined &&
      query.longitude === undefined
    );
  }

  private newArrivalsWhere(): Prisma.ProductWhereInput {
    return {
      ...PRODUCT_ACTIVE_WHERE,
      OR: [
        { listingType: 'NEW_ARRIVAL' },
        { createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
      ],
    };
  }

  private mergeOrFilter(
    where: Prisma.ProductWhereInput,
    orFilter: Prisma.ProductWhereInput[],
  ): void {
    if (where.OR) {
      where.AND = [
        ...(Array.isArray(where.AND)
          ? where.AND
          : where.AND
            ? [where.AND]
            : []),
        { OR: where.OR },
        { OR: orFilter },
      ];
      delete where.OR;
    } else {
      where.OR = orFilter;
    }
  }

  private buildWhereClause(query: ProductQueryDto): Prisma.ProductWhereInput {
    const where: Prisma.ProductWhereInput = { ...PRODUCT_ACTIVE_WHERE };
    const categorySlug = query.category ?? query.categorySlug;

    if (query.categoryId) {
      where.OR = [
        { categoryId: query.categoryId },
        { category: { parentId: query.categoryId, deletedAt: null } },
      ];
    } else if (categorySlug) {
      where.category = {
        deletedAt: null,
        OR: [{ slug: categorySlug }, { parent: { slug: categorySlug } }],
      };
    }
    if (query.featured) where.isFeatured = true;
    if (query.bestSelling) where.isBestSelling = true;
    if (query.listingType) where.listingType = query.listingType;
    if (query.newArrivals) {
      this.mergeOrFilter(where, [
        { listingType: 'NEW_ARRIVAL' },
        { createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
      ]);
    }
    if (query.offers) {
      const now = new Date();
      const offerOr: Prisma.ProductWhereInput[] = [
        {
          offerProducts: {
            some: {
              offer: {
                deletedAt: null,
                status: 'ACTIVE',
                isVisible: true,
                AND: [
                  { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
                  { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
                ],
              },
            },
          },
        },
        { showBulkPricing: true },
        { bulkPrice: { not: null } },
        {
          AND: [{ mrp: { not: null } }, { retailPrice: { gt: 0 } }],
        },
      ];
      this.mergeOrFilter(where, offerOr);
    }
    if (query.ids) {
      const ids = query.ids
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 100);
      if (ids.length) where.id = { in: ids };
    }
    if (query.brand) where.brand = { equals: query.brand, mode: 'insensitive' };
    const productTypeRaw = query.productType ?? query.brickType;
    const productType =
      normalizeBrickProductType(productTypeRaw) ?? productTypeRaw?.trim();
    const grade = normalizeBrickGrade(query.grade) ?? query.grade?.trim();
    if (productType) where.productType = productType;
    if (grade) where.grade = grade;
    if (query.status) where.status = query.status;
    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      where.retailPrice = {
        ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}),
        ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}),
      };
    }
    if (query.search) {
      const searchClause = buildProductSearchClause(query.search);
      if (searchClause) {
        where.AND = [
          ...(Array.isArray(where.AND)
            ? where.AND
            : where.AND
              ? [where.AND]
              : []),
          searchClause,
        ];
      }
    }

    return where;
  }

  private buildOrderBy(
    query: ProductQueryDto,
  ): Prisma.ProductOrderByWithRelationInput[] {
    const sortOrder = query.sortOrder === SortOrder.ASC ? 'asc' : 'desc';

    switch (query.sortBy) {
      case 'price':
      case 'retailPrice':
        return [{ retailPrice: sortOrder }];
      case 'name':
        return [{ name: sortOrder }];
      case 'sales':
        return [{ salesCount: sortOrder }];
      case 'createdAt':
        return [{ createdAt: sortOrder }, { displayOrder: 'asc' }];
      case 'relevance':
        return [{ salesCount: 'desc' }, { name: 'asc' }];
      default:
        if (query.search) {
          return [{ salesCount: 'desc' }, { name: 'asc' }];
        }
        return [{ displayOrder: 'asc' }, { priority: 'desc' }];
    }
  }

  private async getStockMap(
    productIds: string[],
    hubId?: string,
  ): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();

    const inventory = await this.prisma.hubInventory.groupBy({
      by: ['productId'],
      where: {
        productId: { in: productIds },
        ...(hubId ? { hubId } : {}),
        hub: {
          deletedAt: null,
          isActive: true,
          status: EntityStatus.ACTIVE,
        },
      },
      _sum: { availableQty: true },
    });

    return new Map(
      inventory.map((row) => [row.productId, row._sum.availableQty ?? 0]),
    );
  }

  private async getHubInventoryMap(
    productIds: string[],
    hubId?: string,
  ): Promise<
    Map<
      string,
      Array<{
        hubId: string;
        availableQty: number;
        variantId: string | null;
        hubName?: string;
      }>
    >
  > {
    const map = new Map<
      string,
      Array<{
        hubId: string;
        availableQty: number;
        variantId: string | null;
        hubName?: string;
      }>
    >();
    if (productIds.length === 0) return map;

    const rows = await this.prisma.hubInventory.findMany({
      where: {
        productId: { in: productIds },
        availableQty: { gt: 0 },
        ...(hubId ? { hubId } : {}),
        hub: {
          deletedAt: null,
          isActive: true,
          status: EntityStatus.ACTIVE,
        },
      },
      select: {
        productId: true,
        hubId: true,
        variantId: true,
        availableQty: true,
        hub: { select: { name: true } },
      },
      take: productIds.length * 8,
    });

    for (const row of rows) {
      const list = map.get(row.productId) ?? [];
      list.push({
        hubId: row.hubId,
        availableQty: row.availableQty,
        variantId: row.variantId,
        hubName: row.hub.name,
      });
      map.set(row.productId, list);
    }
    return map;
  }

  private discountPercent(mrp: number | null, price: number): number {
    return calculateDiscount(mrp, price).discountPercent;
  }

  private resolveBulkPricing(product: {
    bulkPrice: unknown;
    bulkThreshold: number;
    bulkLabel: string | null;
    bulkPricing?: unknown;
  }): BulkPricingTierDto[] {
    if (Array.isArray(product.bulkPricing) && product.bulkPricing.length > 0) {
      return (product.bulkPricing as BulkTierRaw[])
        .filter(
          (t) =>
            t && typeof t.minQty === 'number' && typeof t.price === 'number',
        )
        .map((t) => ({
          minQty: t.minQty!,
          price: Number(t.price),
          label: t.label ?? `Buy ${t.minQty}+`,
        }))
        .sort((a, b) => a.minQty - b.minQty);
    }

    if (product.bulkPrice != null && product.bulkThreshold > 0) {
      return [
        {
          minQty: product.bulkThreshold,
          price: Number(product.bulkPrice),
          label: product.bulkLabel ?? `Buy ${product.bulkThreshold}+`,
        },
      ];
    }
    return [];
  }

  private isStaleCustomerCatalog(
    products: Array<{ description?: string | null }>,
  ): boolean {
    return products.some((product) =>
      customerDescriptionLooksUnsafe(product.description),
    );
  }

  private async hydrateCatalogProducts<
    T extends {
      id: string;
      description?: string | null;
      variants?: Array<{
        id: string;
        value?: string | null;
        label: string;
        displayUnit: string | null;
        sizeUnit: string | null;
      }>;
    },
  >(products: T[]): Promise<T[]> {
    if (products.length === 0) return products;
    const needsHydrate = products.filter((product) => {
      const metaCount = (
        parseCatalogCommerceMeta(product.description)?.variants ?? []
      ).filter((row) => row.isActive !== false).length;
      return metaCount > (product.variants?.length ?? 0);
    });
    if (needsHydrate.length === 0) return products;

    const results = await Promise.all(
      needsHydrate.map((product) =>
        hydrateMissingVariantsFromCommerceMeta(this.prisma, product),
      ),
    );
    if (!results.some((row) => row.created + row.restored > 0)) {
      return products;
    }

    await this.cache.invalidateProducts();
    const refreshed = await this.prisma.productVariant.findMany({
      where: {
        productId: { in: needsHydrate.map((product) => product.id) },
        deletedAt: null,
        isActive: true,
      },
      orderBy: { displayOrder: 'asc' },
    });
    const byProduct = new Map<string, typeof refreshed>();
    for (const variant of refreshed) {
      const list = byProduct.get(variant.productId) ?? [];
      list.push(variant);
      byProduct.set(variant.productId, list);
    }

    return products.map((product) => {
      const nextVariants = byProduct.get(product.id);
      return nextVariants
        ? ({ ...product, variants: nextVariants } as T)
        : product;
    });
  }

  private async mapHydratedProducts(
    products: Array<Parameters<ProductService['mapProduct']>[0]>,
    stockMap: Map<string, number>,
    hubInvMap: Map<
      string,
      Array<{
        hubId: string;
        availableQty: number;
        variantId: string | null;
        hubName?: string;
      }>
    >,
    etaMap?: Map<string, DeliveryEtaCalculationResult>,
  ): Promise<ProductResponseDto[]> {
    // Home/list rails must stay read-only and lean — hydrate writes belong on detail.
    return products.map((product) =>
      this.mapProduct(
        product,
        false,
        stockMap.get(product.id),
        hubInvMap.get(product.id),
        etaMap?.get(product.id) ?? null,
        { leanList: true },
      ),
    );
  }

  private mapVariants(
    variants:
      | Array<{
          id: string;
          attribute?: string | null;
          value?: string | null;
          attributes?: unknown;
          label: string;
          displayUnit: string | null;
          size: unknown;
          sizeUnit: string | null;
          sku?: string | null;
          price: unknown;
          mrp?: unknown;
          bulkPrice: unknown;
          stock?: number;
          inStock: boolean;
          isActive?: boolean;
          imageUrl?: string | null;
          displayOrder?: number;
        }>
      | undefined,
    productMrp: number | null,
    fulfilmentStock?: number,
  ): ProductVariantResponseDto[] {
    return (variants ?? []).map((v) => {
      const price = Number(v.price);
      const mrp =
        v.mrp != null ? Number(v.mrp) : productMrp;
      const { discountAmount, discountPercent } = calculateDiscount(mrp, price);
      const stockLeft =
        fulfilmentStock != null ? Math.max(0, fulfilmentStock) : (v.stock ?? null);
      const inStock =
        v.isActive === false
          ? false
          : stockLeft == null
            ? v.inStock
            : stockLeft > 0;
      const attributes = normalizeAttributesMap(
        v.attributes && typeof v.attributes === 'object' && !Array.isArray(v.attributes)
          ? (v.attributes as Record<string, string>)
          : undefined,
        v.attribute,
        v.value ?? v.label,
      );
      const unit = v.sizeUnit ?? v.displayUnit;
      return {
        id: v.id,
        label: v.label,
        attribute: v.attribute ?? null,
        value: v.value ?? null,
        attributes,
        unit,
        displayUnit: v.displayUnit,
        size: v.size ? Number(v.size) : null,
        sizeUnit: v.sizeUnit,
        sku: v.sku ?? null,
        price,
        sellingPrice: price,
        mrp,
        discount: discountAmount,
        discountAmount,
        discountPercent,
        bulkPrice: v.bulkPrice ? Number(v.bulkPrice) : null,
        inStock,
        stockLeft,
        stock: stockLeft,
        isActive: v.isActive !== false,
        imageUrl: v.imageUrl ?? null,
        displayOrder: v.displayOrder ?? 0,
      };
    });
  }

  private async catalogEtaMap(
    products: Array<{
      id: string;
      name: string;
      unit: string;
      categoryId: string;
      weightPerUnitKg?: unknown;
      volumePerUnitCft?: unknown;
      loadType?: string | null;
      logisticsType?: string | null;
      isTransportable?: boolean;
      allowDecimalQuantity?: boolean;
      preferredVehicleType?: ProductLogisticsSnapshot['preferredVehicleType'];
      allowedVehicleTypes?: unknown;
      category?: { id: string; slug: string };
    }>,
    distanceKm?: number | null,
  ): Promise<Map<string, DeliveryEtaCalculationResult>> {
    if (distanceKm == null || products.length === 0) return new Map();
    try {
      return await this.deliveryService.previewCatalogEtas(
        products.map((p) => this.toLogisticsSnapshot(p)),
        distanceKm,
      );
    } catch {
      return new Map();
    }
  }

  private toLogisticsSnapshot(product: {
    id: string;
    name: string;
    unit: string;
    categoryId: string;
    weightPerUnitKg?: unknown;
    volumePerUnitCft?: unknown;
    loadType?: string | null;
    logisticsType?: string | null;
    isTransportable?: boolean;
    allowDecimalQuantity?: boolean;
    preferredVehicleType?: ProductLogisticsSnapshot['preferredVehicleType'];
    allowedVehicleTypes?: unknown;
    category?: { id: string; slug: string };
  }): ProductLogisticsSnapshot {
    return {
      productId: product.id,
      name: product.name,
      unit: product.unit,
      categoryId: product.categoryId,
      categorySlug: product.category?.slug ?? null,
      weightPerUnitKg:
        product.weightPerUnitKg != null
          ? Number(product.weightPerUnitKg)
          : null,
      volumePerUnitCft:
        product.volumePerUnitCft != null
          ? Number(product.volumePerUnitCft)
          : null,
      loadType: product.loadType ?? null,
      logisticsType: product.logisticsType ?? null,
      isTransportable: product.isTransportable !== false,
      allowDecimalQuantity: product.allowDecimalQuantity === true,
      preferredVehicleType: product.preferredVehicleType ?? null,
      allowedVehicleTypes: parseAllowedVehicleTypes(
        product.allowedVehicleTypes,
      ),
    };
  }

  private mapProduct(
    product: {
      id: string;
      slug: string;
      sku: string | null;
      name: string;
      nameHi: string | null;
      detailName: string | null;
      brand: string | null;
      brandLogoUrl?: string | null;
      description: string | null;
      categoryId: string;
      productType?: string | null;
      grade: string | null;
      badge: string | null;
      badgeColor: string | null;
      status: string;
      spec: string | null;
      unit: string;
      retailPrice: unknown;
      mrp?: unknown;
      gst: unknown;
      bulkPrice: unknown;
      membershipPrice?: unknown;
      bulkThreshold: number;
      bulkLabel: string | null;
      bulkPricing?: unknown;
      minOrder: number;
      maxOrder: number | null;
      incrementStep?: number;
      defaultQuantity?: number;
      weightPerUnitKg?: unknown;
      volumePerUnitCft?: unknown;
      loadType?: string | null;
      logisticsType?: string | null;
      isTransportable?: boolean;
      allowDecimalQuantity?: boolean;
      preferredVehicleType?: ProductLogisticsSnapshot['preferredVehicleType'];
      allowedVehicleTypes?: unknown;
      hasVariants: boolean;
      defaultVariantId: string | null;
      perPiecePrice: unknown;
      isFeatured: boolean;
      isBestSelling: boolean;
      listingType?: string;
      averageRating?: unknown;
      reviewCount?: number;
      deliveryETA?: string | null;
      specs?: unknown;
      updatedAt?: Date | string | null;
      category: {
        id: string;
        slug: string;
        name: string;
        parentId?: string | null;
        parent?: { id: string; slug: string; name: string } | null;
      };
      images: Array<{
        id: string;
        url: string;
        type?: 'IMAGE' | 'VIDEO' | string;
        altText: string | null;
        isPrimary: boolean;
        displayOrder: number;
        thumbnailUrl?: string | null;
        mimeType?: string | null;
        fileSize?: bigint | number | null;
        storageKey?: string | null;
      }>;
      variants?: Array<{
        id: string;
        attribute?: string | null;
        value?: string | null;
        attributes?: unknown;
        label: string;
        displayUnit: string | null;
        size: unknown;
        sizeUnit: string | null;
        sku?: string | null;
        price: unknown;
        mrp?: unknown;
        bulkPrice: unknown;
        stock?: number;
        inStock: boolean;
        isActive?: boolean;
        imageUrl?: string | null;
        displayOrder?: number;
      }>;
    },
    includeVariants: boolean,
    stockLeft = 0,
    hubInventory?: Array<{
      hubId: string;
      availableQty: number;
      variantId: string | null;
      hubName?: string;
    }>,
    etaPreview: DeliveryEtaCalculationResult | null = null,
    options?: { leanList?: boolean },
  ): ProductResponseDto {
    const retailPrice = Number(product.retailPrice);
    const mrp = product.mrp != null ? Number(product.mrp) : null;
    const bulkPrice = product.bulkPrice ? Number(product.bulkPrice) : null;
    const membershipPrice = null;
    const imageRows = product.images.filter(
      (img) => (img.type ?? 'IMAGE') !== 'VIDEO',
    );
    const preferredUrl = pickPreferredMediaUrl(
      [
        ...imageRows.filter((img) => img.isPrimary).map((img) => img.url),
        ...imageRows.map((img) => img.url),
      ],
    );
    const thumbnail =
      normalizeMediaUrl(preferredUrl, {
        updatedAt: product.updatedAt,
      }) ?? null;
    const gallery = normalizeMediaUrlList(
      // Put preferred URL first so adapters picking gallery[0] stay consistent.
      [
        preferredUrl,
        ...imageRows
          .map((img) => img.url)
          .filter((url) => url !== preferredUrl),
      ],
      { updatedAt: product.updatedAt },
    );
    const leanList = options?.leanList === true;
    const bulkPricing = leanList ? [] : this.resolveBulkPricing(product);
    const isBulkAvailable = leanList
      ? Boolean(product.bulkPrice) || product.bulkThreshold > 0
      : bulkPricing.length > 0;
    const averageRating =
      product.averageRating != null ? Number(product.averageRating) : 0;
    const reviewCount = product.reviewCount ?? 0;
    const isNewArrival = product.listingType === 'NEW_ARRIVAL';
    const mappedVariants = includeVariants
      ? this.mapVariants(product.variants, mrp, stockLeft)
      : undefined;
    const variantCount = includeVariants
      ? (mappedVariants?.length ?? 0)
      : product.hasVariants
        ? Math.max(product.variants?.length ?? 0, 1)
        : (product.variants?.length ?? 0);
    const variants =
      includeVariants && mappedVariants && mappedVariants.length > 0
        ? mappedVariants
        : undefined;
    const cheapestVariant = variants
      ? [...variants].sort((a, b) => a.price - b.price)[0]
      : !includeVariants && product.variants?.[0]
        ? this.mapVariants(product.variants.slice(0, 1), mrp, stockLeft)[0]
        : undefined;
    const variantAttribute = variants?.[0]?.attribute ?? null;
    const deliveryEligible = stockLeft > 0;
    const unit =
      cheapestVariant?.unit ||
      cheapestVariant?.displayUnit ||
      cheapestVariant?.sizeUnit ||
      normalizeCatalogUnit(product.unit) ||
      product.unit;

    const parent = product.category.parent;
    const isChildCategory = Boolean(product.category.parentId && parent);
    const listPrice =
      cheapestVariant != null ? Number(cheapestVariant.price) : retailPrice;
    const listMrp =
      cheapestVariant?.mrp != null ? Number(cheapestVariant.mrp) : mrp;

    const base: ProductResponseDto = {
      id: product.id,
      slug: product.slug,
      sku: product.sku,
      name: product.name,
      nameHi: product.nameHi,
      detailName: product.detailName,
      brand: product.brand,
      brandLogoUrl: product.brandLogoUrl ?? null,
      description: leanList
        ? null
        : htmlToPlainText(product.description) || null,
      categoryId: product.categoryId,
      categorySlug: product.category.slug,
      categoryName: product.category.name,
      subcategoryId: isChildCategory ? product.category.id : null,
      subcategorySlug: isChildCategory ? product.category.slug : null,
      subcategoryName: isChildCategory ? product.category.name : null,
      category: {
        id: product.category.id,
        slug: product.category.slug,
        name: product.category.name,
        parentId: product.category.parentId ?? null,
      },
      grade: product.grade,
      gradeLabel: displayBrickGrade(product.grade) ?? product.grade,
      productType: product.productType ?? null,
      productTypeLabel:
        displayBrickProductType(product.productType) ??
        product.productType ??
        null,
      badge: product.badge,
      badgeColor: product.badgeColor,
      status: stockLeft > 0 ? product.status : 'OUT OF STOCK',
      spec: product.spec,
      unit,
      retailPrice: listPrice,
      price: listPrice,
      mrp: listMrp,
      discountPercent: this.discountPercent(listMrp, listPrice),
      gst: Number(product.gst),
      thumbnail,
      imageUrl: thumbnail,
      gallery: leanList ? (thumbnail ? [thumbnail] : []) : gallery,
      bulkPrice,
      bulkThreshold: product.bulkThreshold,
      bulkLabel: normalizeBulkLabel(product.bulkLabel) ?? product.bulkLabel,
      bulkPricing,
      minOrder: product.minOrder,
      maxOrder: product.maxOrder,
      incrementStep: product.incrementStep ?? 1,
      defaultQuantity: product.defaultQuantity ?? product.minOrder ?? 1,
      weightPerUnit:
        product.weightPerUnitKg != null
          ? Number(product.weightPerUnitKg)
          : null,
      logisticsType: product.logisticsType ?? null,
      hasVariants: product.hasVariants || variantCount > 0,
      defaultVariantId: product.defaultVariantId,
      variantCount,
      variantAttribute,
      perPiecePrice: product.perPiecePrice
        ? Number(product.perPiecePrice)
        : null,
      isFeatured: product.isFeatured,
      isBestSelling: product.isBestSelling,
      isBestseller: product.isBestSelling,
      isNewArrival,
      deliveryEligible,
      averageRating,
      reviewCount,
      rating: averageRating,
      stockLeft,
      availableStock: stockLeft,
      estimatedDeliveryMinutes: etaPreview?.etaMinutes ?? null,
      deliveryETA: etaPreview?.deliveryMessage ?? undefined,
      deliveryMessage: etaPreview?.deliveryMessage ?? undefined,
      membershipPrice,
      isBulkAvailable,
      images: leanList
        ? []
        : imageRows
            .map((img) => this.mapMediaItem(img, product.updatedAt))
            .filter((img) => Boolean(img.url)),
      media: leanList
        ? []
        : product.images
            .map((img) => this.mapMediaItem(img, product.updatedAt))
            .filter((img) => Boolean(img.url)),
    };

    if (variants) {
      base.variants = variants;
      base.variantList = variants;
    }

    if (!leanList && product.specs) {
      base.specs = product.specs as Record<string, string> | null;
    }

    return base;
  }

  private mapMediaItem(
    img: {
      id: string;
      url: string;
      type?: 'IMAGE' | 'VIDEO' | string;
      altText: string | null;
      isPrimary: boolean;
      displayOrder: number;
      thumbnailUrl?: string | null;
      mimeType?: string | null;
      fileSize?: bigint | number | null;
      storageKey?: string | null;
    },
    updatedAt?: Date | string | null,
  ) {
    const type = (img.type === 'VIDEO' ? 'VIDEO' : 'IMAGE') as
      | 'IMAGE'
      | 'VIDEO';
    // Cache-bust images only — query params on MP4s break Expo Go / ExoPlayer.
    const url =
      normalizeMediaUrl(
        img.url,
        type === 'VIDEO' ? undefined : { updatedAt },
      ) ?? '';
    const thumbnailUrl = img.thumbnailUrl
      ? normalizeMediaUrl(img.thumbnailUrl, { updatedAt })
      : null;
    return {
      id: img.id,
      type,
      url,
      imageUrl: url,
      thumbnailUrl,
      mimeType: img.mimeType ?? null,
      fileSize:
        img.fileSize == null
          ? null
          : typeof img.fileSize === 'bigint'
            ? Number(img.fileSize)
            : img.fileSize,
      storageKey: img.storageKey ?? null,
      altText: img.altText,
      isPrimary: type === 'IMAGE' ? img.isPrimary : false,
      displayOrder: img.displayOrder,
      sortOrder: img.displayOrder,
    };
  }
}
