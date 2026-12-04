require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

# A React Native TurboModule: found by React Native's autolinking (and by Expo's, which runs it too), only
# in e2e builds — react-native.config.js leaves the package out of every other `pod install`.
Pod::Spec.new do |s|
  s.name           = 'QuiescoNative'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = 'Quiesco'
  s.homepage       = package['homepage']
  # 15.1: the oldest default deployment target of the supported React Native versions (0.83, Expo SDK 55);
  # autolinking skips a pod whose platform is newer than the app's, silently
  # (.planning/2026-11-16-expo-sdk-55-57).
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: package['repository']['url'] }
  s.static_framework = true

  # IOHIDEvent* (private C API) lives in IOKit.
  s.frameworks = 'IOKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = 'ios/**/*.{h,m,mm,swift}'

  # React-Core, the Codegen output (QuiescoNativeSpec) and the C++ settings a TurboModule needs.
  install_modules_dependencies(s)
end
