Pod::Spec.new do |s|
  s.name           = 'AgentRailWidgetBridge'
  s.version        = '1.0.0'
  s.summary        = 'Shares widget data with the AgentRail Factory widget extension.'
  s.description    = 'App Group snapshot, read-only widget token, widget reloads and Live Activities.'
  s.license        = 'Apache-2.0'
  s.author         = 'AgentRail'
  s.homepage       = 'https://github.com/agentrail-co/software-factory'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/agentrail-co/software-factory.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'ActivityKit', 'Security', 'WidgetKit'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
