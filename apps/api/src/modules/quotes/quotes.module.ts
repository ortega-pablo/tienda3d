import { Module } from '@nestjs/common';
import { DocumentCodeService } from '@/common/utils/document-code';
import { CategoriesModule } from '../categories/categories.module';
import { ChannelsModule } from '../channels/channels.module';
import { CostingModule } from '../costing/costing.module';
import { CustomersModule } from '../customers/customers.module';
import { KeychainScaleTiersModule } from '../keychain-scale-tiers/keychain-scale-tiers.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PricingModule } from '../pricing/pricing.module';
import { WebQuoteRequestsModule } from '../web-quote-requests/web-quote-requests.module';
import { PdfService } from './pdf.service';
import { QuoteExpiryService } from './quote-expiry.service';
import { QuotesController } from './quotes.controller';
import { QuotesService } from './quotes.service';

@Module({
  imports: [
    CostingModule,
    PricingModule,
    ChannelsModule,
    CategoriesModule,
    CustomersModule,
    KeychainScaleTiersModule,
    OutboxModule,
    WebQuoteRequestsModule,
  ],
  controllers: [QuotesController],
  providers: [QuotesService, PdfService, DocumentCodeService, QuoteExpiryService],
  exports: [QuotesService, PdfService],
})
export class QuotesModule {}
