// Read one already open app window. No activation, input, or display capture.
#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <ImageIO/ImageIO.h>
#import <CommonCrypto/CommonDigest.h>
#include <sys/stat.h>

static _Noreturn void fail(const char *message) {
    fprintf(stderr, "%s\n", message);
    exit(1);
}

static NSArray *saveRegions(CGImageRef image, NSDictionary *plan, NSString *output, NSString *suffix, BOOL receipt) {
    if (!image || CGImageGetWidth(image) != [plan[@"width"] unsignedIntegerValue] ||
        CGImageGetHeight(image) != [plan[@"height"] unsignedIntegerValue]) fail("Window dimensions changed. Review framing.");
    NSMutableDictionary *checked = [NSMutableDictionary dictionary];
    NSMutableArray *crops = receipt ? [NSMutableArray array] : nil;
    for (NSDictionary *area in plan[@"areas"]) {
        NSArray *a = area[@"rect"];
        CGRect rect = CGRectMake([a[0] doubleValue], [a[1] doubleValue], [a[2] doubleValue], [a[3] doubleValue]);
        CGImageRef detail = CGImageCreateWithImageInRect(image, rect);
        if (!detail) fail("Region unavailable");
        NSString *name = [[area[@"name"] stringByAppendingString:suffix] stringByAppendingPathExtension:@"png"];
        NSMutableData *bytes = [NSMutableData data];
        CGImageDestinationRef dst = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)bytes, CFSTR("public.png"), 1, NULL);
        if (!dst) fail("Unable to write image");
        // Draw fresh sRGB pixels. ImageIO can add standard size and color tags.
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef context = CGBitmapContextCreate(NULL,rect.size.width,rect.size.height,8,0,space,
            kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(space);
        if (!context) fail("Cannot allocate crop buffer");
        CGContextDrawImage(context,(CGRect){CGPointZero,rect.size},detail);
        CGImageRef normalized = CGBitmapContextCreateImage(context);
        if (!normalized) fail("Cannot convert crop");
        size_t pixelWidth = CGImageGetWidth(normalized);
        size_t pixelHeight = CGImageGetHeight(normalized);
        CGImageDestinationAddImage(dst,normalized,NULL);
        CGImageRelease(normalized);
        CGContextRelease(context);
        BOOL ok = CGImageDestinationFinalize(dst);
        CFRelease(dst);
        CGImageRelease(detail);
        if (!ok) fail("Image write failed");
        unsigned char digest[CC_SHA256_DIGEST_LENGTH];
        CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
        NSMutableString *hash = [NSMutableString string];
        for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [hash appendFormat:@"%02x",digest[i]];
        if (area[@"sha256"] && ![hash isEqualToString:area[@"sha256"]])
            fail("Unreviewed crop. No images written.");
        if (receipt) [crops addObject:@{@"rect": a, @"pixelDimensions": @[@(pixelWidth),@(pixelHeight)], @"sha256": hash}];
        checked[name] = bytes;
        fprintf(stderr,"%s %.0fx%.0f %s\n",name.UTF8String,rect.size.width,rect.size.height,hash.UTF8String);
    }
    for (NSString *name in checked) {
        if (![checked[name] writeToFile:[output stringByAppendingPathComponent:name] atomically:YES])
            fail("Image write failed");
    }
    return crops;
}

static void saveReceipt(NSDictionary *plan, NSString *output, NSString *bundle, NSArray *samples) {
    NSDictionary *receipt = @{@"schemaVersion": @1, @"bundleIdentifier": bundle,
        @"windowPixelDimensions": @[plan[@"width"],plan[@"height"]],
        @"intervalMs": plan[@"intervalMs"], @"samples": samples};
    NSData *data = [NSJSONSerialization dataWithJSONObject:receipt options:NSJSONWritingPrettyPrinted error:NULL];
    if (![data writeToFile:[output stringByAppendingPathComponent:@"review-receipt.json"] atomically:YES])
        fail("Unable to write review receipt");
}

// Skip elapsed cadence slots and leave time between a late delivery and the next request.
static double nextSampleTime(double epoch, double delivered, double ready, double interval) {
    if (!interval) return ready;
    double earliest = fmax(ready, delivered + interval/2);
    return epoch + ceil((earliest-epoch)/interval)*interval;
}

// Preserve actual delivery times for playback, even when requests are paced.
static void sampleWindow(SCContentFilter *filter, SCStreamConfiguration *config,
    NSDictionary *plan, NSString *output, NSString *bundle, NSMutableArray *receipt,
    NSUInteger index, double start, double deadline) {
    if (NSProcessInfo.processInfo.systemUptime >= deadline) fail("Capture timed out");
    [SCScreenshotManager captureImageWithFilter:filter configuration:config
        completionHandler:^(CGImageRef image, NSError *failure) {
        @autoreleasepool {
            double delivered = NSProcessInfo.processInfo.systemUptime;
            if (delivered >= deadline) fail("Capture timed out");
            if (!image) fail("Capture unavailable");
            NSUInteger count = [plan[@"samples"] unsignedIntegerValue];
            double epoch = index == 0 ? delivered : start;
            double deliveryMs = (delivered-epoch)*1000;
            NSString *suffix = count > 1 ? [NSString stringWithFormat:@"-%03lu-%06ld",
                (unsigned long)index, lround(deliveryMs)] : @"";
            NSArray *crops = saveRegions(image,plan,output,suffix,receipt != nil);
            if (receipt) [receipt addObject:@{@"index": @(index), @"deliveryMs": @(deliveryMs), @"crops": crops}];
            double ready = NSProcessInfo.processInfo.systemUptime;
            if (ready >= deadline) fail("Capture timed out");
            if (index + 1 >= count) {
                if (receipt) saveReceipt(plan,output,bundle,receipt);
                exit(0);
            }
            double interval = [plan[@"intervalMs"] doubleValue]/1000;
            double next = nextSampleTime(epoch,delivered,ready,interval);
            if (next >= deadline) fail("Capture timed out before the next sample");
            double delay = fmax(0, next-NSProcessInfo.processInfo.systemUptime);
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(int64_t)(delay*NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                sampleWindow(filter,config,plan,output,bundle,receipt,index+1,epoch,deadline);
            });
        }
    }];
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc == 3 && [@(argv[1]) isEqualToString:@"inspect"]) {
            umask(S_IRWXG | S_IRWXO);
            NSURL *url = [NSURL fileURLWithPath:@(argv[2])];
            [NSApplication sharedApplication];
            [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
            if (!CGPreflightScreenCaptureAccess()) fail("Screen recording access required");
            NSString *bundle = [NSBundle bundleWithURL:url].bundleIdentifier;
            if (!bundle) fail("Invalid app bundle");
            NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle];
            if (apps.count != 1) fail("Open exactly one instance of the chosen app");
            NSRunningApplication *app = apps.firstObject;
            int64_t inspectDuration = 15;
            [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:NO
                completionHandler:^(SCShareableContent *content, NSError *error) {
                @autoreleasepool {
                    if (error || !content) fail("Unable to inspect windows");
                    if (app.terminated) fail("App terminated before inspection");
                    NSMutableArray *windows = [NSMutableArray array];
                    for (SCWindow *window in content.windows) {
                        if (window.owningApplication.processID != app.processIdentifier || window.windowLayer != 0) continue;
                        if (window.frame.size.width < 300 || window.frame.size.height < 200) continue;
                        SCContentFilter *candidate = [[SCContentFilter alloc] initWithDesktopIndependentWindow:window];
                        double scale = candidate.pointPixelScale;
                        NSUInteger logicalW = (NSUInteger)llround(window.frame.size.width);
                        NSUInteger logicalH = (NSUInteger)llround(window.frame.size.height);
                        NSUInteger pixelW = (NSUInteger)llround(window.frame.size.width * scale);
                        NSUInteger pixelH = (NSUInteger)llround(window.frame.size.height * scale);
                        [windows addObject:@{
                            @"windowPixelDimensions": @[@(pixelW), @(pixelH)],
                            @"logicalDimensions": @[@(logicalW), @(logicalH)],
                            @"dpr": @(scale)
                        }];
                    }
                    NSDictionary *result = @{@"bundleIdentifier": bundle, @"windows": windows};
                    NSError *jsonError = nil;
                    NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:&jsonError];
                    if (!data || jsonError) fail("Unable to serialize inspection result");
                    fwrite(data.bytes, 1, data.length, stdout);
                    fputc('\n', stdout);
                    fflush(stdout);
                    exit(0);
                }
            }];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, inspectDuration * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
                fail("Inspection timed out");
            });
            [[NSRunLoop mainRunLoop] run];
            fail("Inspection stopped");
        }
        if (argc != 5) fail("Missing region plan");
        umask(S_IRWXG | S_IRWXO);
        NSDictionary *plan = [NSJSONSerialization JSONObjectWithData:[@(argv[4]) dataUsingEncoding:NSUTF8StringEncoding] options:0 error:NULL];
        NSURL *url = [NSURL fileURLWithPath:@(argv[2])];
        NSString *output = @(argv[3]);
        if ([@(argv[1]) isEqualToString:@"file"]) {
            CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url,NULL);
            if (!src) fail("Cannot open input");
            CGImageRef image = CGImageSourceCreateImageAtIndex(src,0,NULL);
            saveRegions(image,plan,output,@"",NO);
            CGImageRelease(image);
            CFRelease(src);
            return 0;
        }
        int64_t duration = [plan[@"intervalMs"] doubleValue] > 0 ? 30 : 15;
        double deadline = NSProcessInfo.processInfo.systemUptime + duration;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        if (!CGPreflightScreenCaptureAccess()) fail("Screen recording access required");
        NSString *bundle = [NSBundle bundleWithURL:url].bundleIdentifier;
        if (!bundle) fail("Invalid app bundle");
        NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle];
        if (apps.count != 1) fail("Open exactly one instance of the chosen app");
        NSRunningApplication *app = apps.firstObject;
        [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:NO
            completionHandler:^(SCShareableContent *content, NSError *error) {
            SCContentFilter *filter = nil;
            for (SCWindow *window in content.windows) {
                if (window.owningApplication.processID != app.processIdentifier || window.windowLayer != 0) continue;
                if (window.frame.size.width < 300 || window.frame.size.height < 200) continue;
                SCContentFilter *candidate = [[SCContentFilter alloc] initWithDesktopIndependentWindow:window];
                if (round(window.frame.size.width * candidate.pointPixelScale) != [plan[@"width"] unsignedIntegerValue] ||
                    round(window.frame.size.height * candidate.pointPixelScale) != [plan[@"height"] unsignedIntegerValue]) continue;
                if (filter) fail("Ambiguous window. Select a unique size.");
                filter = candidate;
            }
            if (!filter || app.terminated) fail("No capturable app window");
            SCStreamConfiguration *config = [SCStreamConfiguration new];
            config.showsCursor = NO;
            config.ignoreShadowsSingleWindow = YES;
            config.width = [plan[@"width"] unsignedIntegerValue];
            config.height = [plan[@"height"] unsignedIntegerValue];
            NSMutableArray *receipt = [plan[@"receipt"] boolValue] ? [NSMutableArray array] : nil;
            sampleWindow(filter,config,plan,output,bundle,receipt,0,0,deadline);
        }];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,duration*NSEC_PER_SEC), dispatch_get_main_queue(), ^{ fail("Capture timed out"); });
        [[NSRunLoop mainRunLoop] run];
        fail("Capture stopped");
    }
}
