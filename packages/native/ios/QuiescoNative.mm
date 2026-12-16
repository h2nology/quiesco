/**
 * The QuiescoNative TurboModule on iOS: Codegen's protocol (src/NativeQuiescoNative.ts → QuiescoNativeSpec)
 * handed on to QuiescoNativeImpl (Swift). React Native finds the class by its name; nothing registers it.
 *
 * - Promise methods run on the main thread (UIKit); `idleState` and `getLaunchParams` are synchronous
 *   and run on the JS thread.
 * - Starting up does not wait for JS: a TurboModule is created when JS first asks for it, which is after
 *   the app read the URL it was opened with. `+load` observes the app finishing its launch instead.
 */
#import <QuiescoNativeSpec/QuiescoNativeSpec.h>
#import <UIKit/UIKit.h>
#import <objc/runtime.h>

#if __has_include(<QuiescoNative/QuiescoNative-Swift.h>)
#import <QuiescoNative/QuiescoNative-Swift.h>
#else
#import "QuiescoNative-Swift.h"
#endif

@interface QuiescoNative : NSObject <NativeQuiescoNativeSpec>
@end

/** Run on the main thread, later (a promise method never answers before it returns). */
#define QS_MAIN(call) dispatch_async(dispatch_get_main_queue(), ^{ call; })

/**
 * `app.device.relaunch({ url })`: React Native's `Linking.getInitialURL()` reads the launch options of
 * the process, which a launch argument cannot set, so it answers with `-quiescoUrl` when the app was
 * launched with one (expo-linking gets it from QuiescoNativeImpl.deliverLaunchUrl).
 */
static void QSAnswerInitialURL(void)
{
  NSString *url = [QuiescoNativeImpl launchUrl];
  if (url == nil) {
    return;
  }
  Method method = class_getInstanceMethod(NSClassFromString(@"RCTLinkingManager"), NSSelectorFromString(@"getInitialURL:reject:"));
  if (method == NULL) {
    NSLog(@"[quiesco] -quiescoUrl given but RCTLinkingManager has no getInitialURL:reject:");
    return;
  }
  method_setImplementation(method, imp_implementationWithBlock(^(__unused id linking, RCTPromiseResolveBlock resolve, __unused RCTPromiseRejectBlock reject) {
    resolve(url);
  }));
}

@implementation QuiescoNative

+ (NSString *)moduleName
{
  return @"QuiescoNative";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

+ (void)load
{
  [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidFinishLaunchingNotification
                                                  object:nil
                                                   queue:NSOperationQueue.mainQueue
                                              usingBlock:^(__unused NSNotification *note) {
                                                QSAnswerInitialURL();
                                                [QuiescoNativeImpl start];
                                              }];
}

- (instancetype)init
{
  if ((self = [super init])) {
    // Already started unless the app finished launching before this image was loaded.
    QS_MAIN([QuiescoNativeImpl start]);
  }
  return self;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeQuiescoNativeSpecJSI>(params);
}

#pragma mark - synchronous (JS thread)

- (NSDictionary *)getLaunchParams
{
  return [QuiescoNativeImpl getLaunchParams];
}

- (NSDictionary *)idleState
{
  return [QuiescoNativeImpl idleState];
}

#pragma mark - promises (main thread)

- (void)suspend:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl suspend:resolve reject:reject]);
}

- (void)setOrientation:(BOOL)landscape resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl setOrientation:landscape resolve:resolve reject:reject]);
}

/** Android only (src/index.ts does not offer it on iOS): `simctl push` delivers notifications here. */
- (void)postNotification:(NSString *)title
                    body:(NSString *)body
                    data:(NSDictionary *)data
                 resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject
{
  reject(@"E_UNSUPPORTED", @"postNotification is Android only", nil);
}

- (void)getClipboard:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl getClipboard:resolve reject:reject]);
}

- (void)setClipboard:(NSString *)text resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl setClipboard:text resolve:resolve reject:reject]);
}

- (void)locate:(double)tag resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl locate:tag resolve:resolve reject:reject]);
}

- (void)hitAt:(double)tag x:(double)x y:(double)y resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl hitAt:tag x:x y:y resolve:resolve reject:reject]);
}

- (void)tap:(double)tag
          x:(double)x
          y:(double)y
     holdMs:(double)holdMs
      count:(double)count
    resolve:(RCTPromiseResolveBlock)resolve
     reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl tap:tag x:x y:y holdMs:holdMs count:count resolve:resolve reject:reject]);
}

- (void)swipe:(double)tag
        fromX:(double)fromX
        fromY:(double)fromY
          toX:(double)toX
          toY:(double)toY
   durationMs:(double)durationMs
      resolve:(RCTPromiseResolveBlock)resolve
       reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl swipe:tag fromX:fromX fromY:fromY toX:toX toY:toY durationMs:durationMs resolve:resolve reject:reject]);
}

- (void)typeText:(double)tag text:(NSString *)text replace:(BOOL)replace resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl typeText:tag text:text replace:replace resolve:resolve reject:reject]);
}

- (void)gesture:(double)tag path:(NSArray *)path resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl gesture:tag path:path resolve:resolve reject:reject]);
}

- (void)multiGesture:(double)tag
         fingerCount:(double)fingerCount
              frames:(NSArray *)frames
             resolve:(RCTPromiseResolveBlock)resolve
              reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl multiGesture:tag fingerCount:fingerCount frames:frames resolve:resolve reject:reject]);
}

- (void)pressKey:(double)tag key:(NSString *)key resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl pressKey:tag key:key resolve:resolve reject:reject]);
}

- (void)openUrl:(NSString *)url resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl openUrl:url resolve:resolve reject:reject]);
}

- (void)sliderInfo:(double)tag resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl sliderInfo:tag resolve:resolve reject:reject]);
}

- (void)wheelInfo:(double)tag resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl wheelInfo:tag resolve:resolve reject:reject]);
}

- (void)accessibilityAction:(double)tag
                       name:(NSString *)name
                      label:(NSString *)label
                      index:(double)index
                customIndex:(double)customIndex
                    resolve:(RCTPromiseResolveBlock)resolve
                     reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl accessibilityAction:tag name:name label:label index:index customIndex:customIndex resolve:resolve reject:reject]);
}

- (void)windowInsets:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl windowInsets:resolve reject:reject]);
}

- (void)webviewInfo:(double)tag resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl webviewInfo:tag resolve:resolve reject:reject]);
}

- (void)webviewEval:(double)tag script:(NSString *)script resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl webviewEval:tag script:script resolve:resolve reject:reject]);
}

- (void)webviewAddStartScript:(double)tag source:(NSString *)source resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl webviewAddStartScript:tag source:source resolve:resolve reject:reject]);
}

- (void)setScrollIndicators:(double)tag visible:(BOOL)visible resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl setScrollIndicators:tag visible:visible resolve:resolve reject:reject]);
}

- (void)textRects:(double)tag ranges:(NSArray *)ranges numberOfLines:(double)numberOfLines resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  QS_MAIN([QuiescoNativeImpl textRects:tag ranges:ranges numberOfLines:numberOfLines resolve:resolve reject:reject]);
}

@end
