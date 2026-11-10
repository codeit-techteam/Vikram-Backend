import { Injectable, Logger } from '@nestjs/common';
import { EntityStatus } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../common/database/prisma.service';
import { PRODUCT_ACTIVE_WHERE } from '../../../common/utils/prisma.util';
import { ProductService } from '../../product/product.service';
import { ProductQueryDto } from '../../product/dto/product-query.dto';
import { DEFAULT_CATEGORY_ALIASES } from './default-category-aliases';
import {
  decideVoiceResolution,
  parseVoiceTranscript,
  type VoiceCategoryRef,
  type VoiceDecision,
  type VoiceProductSnapshot,
} from './voice-intent';

const CATALOG_CACHE_MS = 60_000;
const PRODUCT_PREVIEW_LIMIT = 8;

export interface VoiceSearchRequest {
  transcript: string;
  language?: string;
  customerId?: string;
  deliveryAddressId?: string;
  latitude?: number;
  longitude?: number;
  pincode?: string;
}

@Injectable()
export class VoiceSearchService {
  private readonly logger = new Logger(VoiceSearchService.name);
  private aliasSeeded = false;
  private aliasTableUnavailable = false;
  private catalogCache: {
    at: number;
    categories: VoiceCategoryRef[];
    brands: string[];
  } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly productService: ProductService,
  ) {}

  async resolve(request: VoiceSearchRequest): Promise<VoiceDecision> {
    const started = Date.now();
    const catalog = await this.loadCatalog();
    const parsed = parseVoiceTranscript(
      request.transcript,
      catalog.categories,
      catalog.brands,
    );

    const needsProducts =
      parsed.kind === 'search' &&
      (parsed.availabilityAsked ||
        Boolean(parsed.brand) ||
        Boolean(parsed.productQuery) ||
        parsed.minPrice != null ||
        parsed.maxPrice != null ||
        parsed.categories.length === 0);

    let products: VoiceProductSnapshot[] = [];
    let total = 0;
    let locationKnown = false;

    if (needsProducts) {
      const location = await this.resolveLocation(request);
      locationKnown = location.known;
      const category = parsed.categories[0];
      const query: ProductQueryDto = {
        page: 1,
        limit: PRODUCT_PREVIEW_LIMIT,
        category: category?.slug,
        brand: parsed.brand ?? undefined,
        search: parsed.productQuery || undefined,
        minPrice: parsed.minPrice,
        maxPrice: parsed.maxPrice,
        latitude: location.latitude,
        longitude: location.longitude,
        pincode: location.pincode,
      };
      const page = await this.productService.findAll(query);
      total = page.meta.total;
      products = page.items.map((item) => ({
        id: item.id,
        slug: item.slug,
        name: item.name,
        brand: item.brand ?? null,
        categoryId: item.categoryId,
        categorySlug: item.categorySlug,
        categoryName: item.categoryName,
        price: item.price,
        unit: item.unit,
        imageUrl: item.imageUrl ?? null,
        stockLeft: item.stockLeft ?? 0,
      }));
    }

    const decision = decideVoiceResolution({
      transcript: request.transcript,
      parsed,
      products,
      total,
      locationKnown,
      featuredCategories: catalog.categories.slice(0, 6),
    });

    this.logger.log(
      `voice code=${decision.code} intent=${decision.intent} category=${decision.category?.slug ?? '-'} total=${decision.total} chars=${request.transcript.trim().length} ms=${Date.now() - started}`,
    );

    return decision;
  }

  private async loadCatalog(): Promise<{
    categories: VoiceCategoryRef[];
    brands: string[];
  }> {
    if (
      this.catalogCache &&
      Date.now() - this.catalogCache.at < CATALOG_CACHE_MS
    ) {
      return this.catalogCache;
    }

    const rows = await this.prisma.category.findMany({
      where: {
        deletedAt: null,
        status: EntityStatus.ACTIVE,
        isVisible: true,
        NOT: { slug: 'hardware' },
      },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, slug: true, name: true, nameHi: true },
    });

    await this.seedDefaultAliases(rows);
    const stored = await this.readStoredAliases();
    const categories = rows.map((row) => {
      const extras = [
        ...(DEFAULT_CATEGORY_ALIASES[row.slug] ?? []),
        ...(stored.get(row.slug) ?? []),
      ];
      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        nameHi: row.nameHi,
        aliases: extras,
      };
    });

    const brandRows = await this.prisma.product.findMany({
      where: { ...PRODUCT_ACTIVE_WHERE, brand: { not: null } },
      distinct: ['brand'],
      select: { brand: true },
    });
    const brands = brandRows
      .map((row) => row.brand?.trim() ?? '')
      .filter((brand) => brand.length > 1);

    this.catalogCache = { at: Date.now(), categories, brands };
    return this.catalogCache;
  }

  private async seedDefaultAliases(
    categories: { id: string; slug: string }[],
  ): Promise<void> {
    if (this.aliasSeeded || this.aliasTableUnavailable) return;

    const data: { categoryId: string; alias: string; locale: string }[] = [];
    for (const category of categories) {
      for (const alias of DEFAULT_CATEGORY_ALIASES[category.slug] ?? []) {
        const value = alias.trim().toLowerCase();
        if (value.length < 2 || value.length > 160) continue;
        data.push({
          categoryId: category.id,
          alias: value,
          locale: /[\u0900-\u097f]/i.test(value) ? 'hi' : 'en',
        });
      }
    }
    if (data.length === 0) {
      this.aliasSeeded = true;
      return;
    }

    try {
      await this.prisma.categoryAlias.createMany({
        data,
        skipDuplicates: true,
      });
      this.aliasSeeded = true;
    } catch (error) {
      this.aliasTableUnavailable = true;
      this.logger.warn(
        `Category alias table is not ready (${error instanceof Error ? error.message : 'unknown'}). Using built-in aliases.`,
      );
    }
  }

  private async readStoredAliases(): Promise<Map<string, string[]>> {
    if (this.aliasTableUnavailable) return new Map();
    try {
      const rows = await this.prisma.categoryAlias.findMany({
        select: { alias: true, category: { select: { slug: true } } },
      });
      const map = new Map<string, string[]>();
      for (const row of rows) {
        const list = map.get(row.category.slug) ?? [];
        list.push(row.alias);
        map.set(row.category.slug, list);
      }
      return map;
    } catch (error) {
      this.aliasTableUnavailable = true;
      this.logger.warn(
        `Could not read category aliases (${error instanceof Error ? error.message : 'unknown'}).`,
      );
      return new Map();
    }
  }

  private async resolveLocation(request: VoiceSearchRequest): Promise<{
    latitude?: number;
    longitude?: number;
    pincode?: string;
    known: boolean;
  }> {
    if (
      request.latitude != null &&
      request.longitude != null &&
      Number.isFinite(request.latitude) &&
      Number.isFinite(request.longitude)
    ) {
      return {
        latitude: request.latitude,
        longitude: request.longitude,
        pincode: request.pincode,
        known: true,
      };
    }

    if (!request.customerId || !request.deliveryAddressId) {
      return { known: false };
    }

    const address = await this.prisma.address.findFirst({
      where: {
        id: request.deliveryAddressId,
        customerId: request.customerId,
        deletedAt: null,
      },
      select: { latitude: true, longitude: true, pincode: true },
    });
    if (address?.latitude == null || address.longitude == null) {
      return { pincode: address?.pincode, known: false };
    }
    return {
      latitude: Number(address.latitude),
      longitude: Number(address.longitude),
      pincode: address.pincode,
      known: true,
    };
  }
}
