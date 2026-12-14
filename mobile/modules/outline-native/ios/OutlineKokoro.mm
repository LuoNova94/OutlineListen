#import "OutlineKokoro.h"

#if OUTLINE_HAS_SHERPA
#include "c-api.h"

static NSString *modelRoot(void) {
  return [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"kokoro-zh"];
}

static NSString *modelFile(NSString *name) {
  return [modelRoot() stringByAppendingPathComponent:name];
}
#endif

@implementation OutlineKokoro {
#if OUTLINE_HAS_SHERPA
  const SherpaOnnxOfflineTts *_engine;
#endif
}

+ (BOOL)assetsAvailable {
#if OUTLINE_HAS_SHERPA
  NSArray<NSString *> *required = @[@"model.int8.onnx", @"voices.bin", @"tokens.txt", @"lexicon-us-en.txt",
    @"lexicon-zh.txt", @"date-zh.fst", @"number-zh.fst", @"phone-zh.fst"];
  for (NSString *file in required) {
    if (![NSFileManager.defaultManager isReadableFileAtPath:modelFile(file)]) return NO;
  }
  return YES;
#else
  return NO;
#endif
}

- (nullable NSString *)generationErrorForText:(NSString *)text
                                     speaker:(NSInteger)speaker
                                  outputPath:(NSString *)outputPath {
#if OUTLINE_HAS_SHERPA
  if (speaker != 5 && speaker != 90) return @"无法识别所选音色。";
  // Standalone monosyllables are unstable in Kokoro. Reuse the onset
  // of a contextual recording, only for an isolated list number.
  if (text.length == 2 && [text hasSuffix:@"，"]) {
    NSUInteger index = [@"一二三四五六七八九十" rangeOfString:[text substringToIndex:1]].location;
    if (index != NSNotFound) {
      NSString *name = [NSString stringWithFormat:@"ordinal-zh/%ld-%lu.wav", (long)speaker, (unsigned long)index + 1];
      NSData *clip = [NSData dataWithContentsOfFile:modelFile(name)];
      if (clip.length > 44 && [clip writeToFile:outputPath atomically:YES]) return nil;
    }
  }
  if (!_engine) {
    if (![OutlineKokoro assetsAvailable]) return @"当前安装包缺少本地普通话音色。";
    NSString *model = modelFile(@"model.int8.onnx");
    NSString *voices = modelFile(@"voices.bin");
    NSString *tokens = modelFile(@"tokens.txt");
    NSString *lexicons = [@[modelFile(@"lexicon-us-en.txt"), modelFile(@"lexicon-zh.txt")] componentsJoinedByString:@","];
    NSString *rules = [@[modelFile(@"phone-zh.fst"), modelFile(@"date-zh.fst"), modelFile(@"number-zh.fst")] componentsJoinedByString:@","];
    SherpaOnnxOfflineTtsConfig config = {};
    config.model.kokoro.model = model.UTF8String;
    config.model.kokoro.voices = voices.UTF8String;
    config.model.kokoro.tokens = tokens.UTF8String;
    config.model.kokoro.lexicon = lexicons.UTF8String;
    config.model.num_threads = 2;
    config.model.provider = "cpu";
    config.max_num_sentences = 1;
    config.rule_fsts = rules.UTF8String;
    _engine = SherpaOnnxCreateOfflineTts(&config);
    if (!_engine) return @"无法载入本地普通话音色。";
  }
  SherpaOnnxGenerationConfig generation = {};
  generation.silence_scale = 0.5f;
  generation.speed = 0.92f;
  generation.sid = (int32_t)speaker;
  generation.extra = R"({"min_words_in_sentence":"32","max_words_in_sentence":"100"})";
  const SherpaOnnxGeneratedAudio *audio = SherpaOnnxOfflineTtsGenerateWithConfig(_engine, text.UTF8String, &generation, nullptr, nullptr);
  if (!audio) return @"这段文字未能合成朗读。";
  BOOL wroteAudio = audio->n > 0 && SherpaOnnxWriteWave(audio->samples, audio->n, audio->sample_rate, outputPath.fileSystemRepresentation);
  SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
  return wroteAudio ? nil : @"未能保存这段朗读音频。";
#else
  return @"当前安装包缺少本地普通话音色。";
#endif
}

- (void)dealloc {
#if OUTLINE_HAS_SHERPA
  if (_engine) SherpaOnnxDestroyOfflineTts(_engine);
#endif
}

@end
