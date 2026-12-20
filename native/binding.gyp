{
  "targets": [{
    "target_name": "audio",
    "sources": ["addon.cpp"],
    "dependencies": ["<!(node -p \"require('node-addon-api').targets\"):node_addon_api_except_all"],
    "defines": ["NAPI_VERSION=9"],
    "conditions": [
      ["OS=='linux'", { "libraries": ["-ldl"], "cflags_cc": ["-std=c++17"] }],
      ["OS=='mac'", { "xcode_settings": {"CLANG_CXX_LANGUAGE_STANDARD": "c++17", "MACOSX_DEPLOYMENT_TARGET": "12.0"} }],
      ["OS=='win'", { "msvs_settings": {"VCCLCompilerTool": {"AdditionalOptions": ["/std:c++17", "/utf-8"]}} }]
    ]
  }]
}
