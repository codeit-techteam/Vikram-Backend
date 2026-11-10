import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MIN_AUDIO_BYTES = 800;

const ALLOWED_MIME = new Set([
  'audio/m4a',
  'audio/mp4',
  'audio/aac',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'audio/3gpp',
  'audio/3gpp2',
  'audio/amr',
  'audio/x-m4a',
  'application/octet-stream',
]);

@Injectable()
export class VoiceTranscriptionService {
  private readonly logger = new Logger(VoiceTranscriptionService.name);

  constructor(private readonly config: ConfigService) {}

  async transcribe(
    file: Express.Multer.File | undefined,
    language?: string,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('No speech was recorded.');
    }
    if (file.size > MAX_AUDIO_BYTES || file.buffer.length > MAX_AUDIO_BYTES) {
      throw new BadRequestException(
        'Recording is too large. Try a shorter search.',
      );
    }
    if (file.buffer.length < MIN_AUDIO_BYTES) {
      throw new BadRequestException('No speech detected. Please try again.');
    }

    const mime = (file.mimetype || 'application/octet-stream').toLowerCase();
    if (!ALLOWED_MIME.has(mime)) {
      throw new BadRequestException('Unsupported audio format.');
    }

    const provider = this.resolveProvider();
    if (!provider) {
      throw new ServiceUnavailableException({
        message:
          'Voice transcription is not configured. Add OPENAI_API_KEY or GROQ_API_KEY on the server. On-device speech recognition requires an Expo development build.',
        code: 'TRANSCRIPTION_UNAVAILABLE',
      });
    }

    const started = Date.now();
    const transcript = await this.callProvider(provider, file, language);
    this.logger.log(
      `voice transcription provider=${provider.name} bytes=${file.buffer.length} mime=${mime} ms=${Date.now() - started} chars=${transcript.length}`,
    );
    return transcript;
  }

  private resolveProvider(): {
    name: 'openai' | 'groq';
    key: string;
    url: string;
    model: string;
  } | null {
    const preferred = (this.config.get<string>('voice.provider') ?? 'auto')
      .trim()
      .toLowerCase();
    const openaiKey = this.config.get<string>('voice.openaiApiKey')?.trim();
    const groqKey = this.config.get<string>('voice.groqApiKey')?.trim();

    const openai = openaiKey
      ? {
          name: 'openai' as const,
          key: openaiKey,
          url: 'https://api.openai.com/v1/audio/transcriptions',
          model:
            this.config.get<string>('voice.openaiModel')?.trim() || 'whisper-1',
        }
      : null;
    const groq = groqKey
      ? {
          name: 'groq' as const,
          key: groqKey,
          url: 'https://api.groq.com/openai/v1/audio/transcriptions',
          model:
            this.config.get<string>('voice.groqModel')?.trim() ||
            'whisper-large-v3-turbo',
        }
      : null;

    if (preferred === 'openai') return openai;
    if (preferred === 'groq') return groq;
    return openai ?? groq;
  }

  private async callProvider(
    provider: { name: string; key: string; url: string; model: string },
    file: Express.Multer.File,
    language?: string,
  ): Promise<string> {
    const filename = file.originalname?.trim() || 'voice.m4a';
    const body = new FormData();
    body.append(
      'file',
      new File([new Uint8Array(file.buffer)], filename, {
        type: file.mimetype || 'audio/m4a',
      }),
    );
    body.append('model', provider.model);
    body.append(
      'prompt',
      'Bajriwala construction materials in India. Brands and words: cement, UltraTech, ACC, Ambuja, bricks, AAC blocks, sand, RMC, waterproofing, Fevicol, putty, stone chips, सीमेंट, ईंट, रेत, गिट्टी, अल्ट्राटेक.',
    );
    const hint = language?.toLowerCase() ?? '';
    if (hint.startsWith('hi')) body.append('language', 'hi');

    const timeoutMs = this.config.get<number>('voice.timeoutMs') ?? 20000;
    let response: Response;
    try {
      response = await fetch(provider.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.key}` },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.logger.error(
        `voice transcription ${provider.name} failed: ${error instanceof Error ? error.name : 'error'}`,
      );
      throw new ServiceUnavailableException({
        message: 'Speech transcription timed out. Please try again.',
        code: 'TRANSCRIPTION_TIMEOUT',
      });
    }

    if (!response.ok) {
      this.logger.error(
        `voice transcription ${provider.name} status=${response.status}`,
      );
      throw new ServiceUnavailableException({
        message: 'Speech transcription failed. Please try again.',
        code: 'TRANSCRIPTION_FAILED',
      });
    }

    const payload = (await response.json()) as { text?: string };
    const transcript = payload.text?.trim() ?? '';
    if (!transcript) {
      throw new BadRequestException('No speech detected. Please try again.');
    }
    return transcript.slice(0, 400);
  }
}
