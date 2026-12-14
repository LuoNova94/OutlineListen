#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface OutlineKokoro : NSObject
+ (BOOL)assetsAvailable;
- (nullable NSString *)generationErrorForText:(NSString *)text
                                     speaker:(NSInteger)speaker
                                  outputPath:(NSString *)outputPath NS_SWIFT_NAME(generationError(text:speaker:outputPath:));
@end

NS_ASSUME_NONNULL_END
