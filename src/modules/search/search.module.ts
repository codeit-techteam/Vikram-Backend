import { Module } from '@nestjs/common';
import { ProductModule } from '../product/product.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { VoiceSearchService } from './voice/voice-search.service';
import { VoiceTranscriptionService } from './voice/voice-transcription.service';

@Module({
  imports: [ProductModule],
  controllers: [SearchController],
  providers: [SearchService, VoiceSearchService, VoiceTranscriptionService],
  exports: [SearchService],
})
export class SearchModule {}
