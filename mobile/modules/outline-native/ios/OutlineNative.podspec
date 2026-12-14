Pod::Spec.new do |s|
  s.name           = 'OutlineNative'
  s.version        = '0.1.0'
  s.summary        = 'Local speech, document recognition and playback for OutlineListen'
  s.description    = s.summary
  s.license        = { :type => 'MIT' }
  s.author         = 'OutlineListen'
  s.homepage       = 'https://github.com/LuoNova94/OutlineListen'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'MediaPlayer', 'PDFKit', 'Vision', 'BackgroundTasks'
  s.source_files = '*.swift'
end
