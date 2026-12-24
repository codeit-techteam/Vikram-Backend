import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import configuration from './common/config/configuration';
import { validate } from './common/config/env.validation';
import { EmailModule } from './common/email/email.module';
import { DatabaseModule } from './common/database/database.module';
import { RedisModule } from './common/database/redis.module';
import { CacheModule } from './common/cache/cache.module';
import { HealthModule } from './common/health/health.module';
import { QueueModule } from './common/queue/queue.module';
import { BannerModule } from './modules/banner/banner.module';
import { CategoryModule } from './modules/category/category.module';
import { CmsModule } from './modules/cms/cms.module';
import { DeliveryPromotionModule } from './modules/delivery-promotion/delivery-promotion.module';
import { HomeModule } from './modules/home/home.module';
import { NotificationModule } from './modules/notification/notification.module';
import { OfferModule } from './modules/offer/offer.module';
import { ProductModule } from './modules/product/product.module';
import { SearchModule } from './modules/search/search.module';
import { VideoModule } from './modules/video/video.module';
import { AuthModule } from './auth/auth.module';
import { CustomerModule } from './modules/customer/customer.module';
import { CustomerSitesModule } from './modules/customer-sites/customer-sites.module';
import { GstModule } from './modules/gst/gst.module';
import { WishlistModule } from './modules/wishlist/wishlist.module';
import { CartModule } from './modules/cart/cart.module';
import { CheckoutModule } from './modules/checkout/checkout.module';
import { CoverageModule } from './modules/coverage/coverage.module';
import { DeliveryModule } from './modules/delivery/delivery.module';
import { GeocodingModule } from './modules/geocoding/geocoding.module';
import { ServiceabilityModule } from './modules/serviceability/serviceability.module';
import { OrdersModule } from './modules/orders/orders.module';
import { OrderTrackingModule } from './modules/order-tracking/order-tracking.module';
import { InvoiceModule } from './modules/invoice/invoice.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { BusinessConfigModule } from './modules/business/business-config.module';
import { RefundsModule } from './modules/refunds/refunds.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { SupportModule } from './modules/support/support.module';
import { CustomerProfileModule } from './modules/customer-profile/customer-profile.module';
import { LoyaltyModule } from './modules/loyalty/loyalty.module';
import { BulkModule } from './modules/bulk/bulk.module';
import { ExpertCallbackModule } from './modules/expert-callback/expert-callback.module';
import { TestimonialsModule } from './modules/testimonials/testimonials.module';
import { EmergencyOrderModule } from './modules/emergency-order/emergency-order.module';
import { AdminModule } from './admin/admin.module';
import { HubModule } from './hub/hub.module';
import { SchedulerModule } from './modules/scheduler/scheduler.module';
import { RealtimeModule } from './realtime/realtime.module';
import { StorageModule } from './storage/storage.module';
import { PushModule } from './modules/push/push.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validate,
      envFilePath: ['.env.development', '.env'],
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        pinoHttp: {
          level:
            configService.get<string>('app.env') === 'production'
              ? 'info'
              : 'debug',
          transport:
            configService.get<string>('app.env') !== 'production'
              ? {
                  target: 'pino-pretty',
                  options: { singleLine: true, colorize: true },
                }
              : undefined,
          redact: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-razorpay-signature"]',
            'req.headers["x-customer-id"]',
            'SUREPASS_API_TOKEN',
            '*.surepass.apiToken',
          ],
        },
      }),
    }),
    DatabaseModule,
    EmailModule,
    RedisModule,
    CacheModule,
    StorageModule,
    QueueModule,
    HealthModule,
    CategoryModule,
    ProductModule,
    BannerModule,
    OfferModule,
    VideoModule,
    CmsModule,
    DeliveryPromotionModule,
    HomeModule,
    SearchModule,
    NotificationModule,
    PushModule,
    AuthModule,
    CustomerModule,
    CustomerSitesModule,
    GstModule,
    CustomerProfileModule,
    WishlistModule,
    CartModule,
    CheckoutModule,
    CoverageModule,
    DeliveryModule,
    GeocodingModule,
    ServiceabilityModule,
    OrdersModule,
    OrderTrackingModule,
    InvoiceModule,
    PaymentsModule,
    InventoryModule,
    BusinessConfigModule,
    RefundsModule,
    ReviewsModule,
    SupportModule,
    LoyaltyModule,
    BulkModule,
    ExpertCallbackModule,
    TestimonialsModule,
    EmergencyOrderModule,
    AdminModule,
    HubModule,
    SchedulerModule,
    RealtimeModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
