# 火山 MediaKit 视频画质增强工具接口字段

这是视频处理协议，不是视频生成模型。它接收已有视频并输出增强后的视频，Provider 类型为 `processing`。

## 视频画质增强

| 版本 | Provider | 创建任务 API | 限定字段 |
| --- | --- | --- | --- |
| 大模型版 | `volcengine-mediakit-enhance-video` | `POST /api/v1/tools/enhance-video-generative` | 无 |
| 极速版 | `volcengine-mediakit-enhance-video-fast` | `POST /api/v1/tools/enhance-video-fast` | 无 |
| 标准版 | `volcengine-mediakit-enhance-video-standard` | `POST /api/v1/tools/enhance-video` | `tool_version=standard` |
| 专业版 | `volcengine-mediakit-enhance-video-professional` | `POST /api/v1/tools/enhance-video` | `tool_version=professional` |

四个版本使用同一个 MediaKit API Key 作为 Bearer 凭据，默认主机为 `mediakit.cn-beijing.volces.com`。创建返回 `task_id`，失败信息从 `error.code` 读取。使用 `GET /api/v1/tasks/{{taskId}}` 查询。宿主存储 `result.video_url` 对应的成片，并读取 `result.duration`、`result.fps`、`result.resolution` 用于结算。

### 请求字段

| 上游字段 | 统一来源 | 说明 |
| --- | --- | --- |
| `video_url` | `request.videos[0]` | 公网 URL。输入短边至少 360。大模型版仅 SDR，输入短边最多 1080、长边最多 1920。极速、标准和专业版输入短边最多 1440、长边最多 2560。 |
| `resolution` | `request.resolution` | 各版本提供 720p、1080p、2K、4K，标准版与专业版还提供 6K 和 8K。 |
| `fps` | `providerOptions.<provider>.fps` | 15–120。省略时保持原帧率。 |
| `bitrate_level` | `providerOptions.….bitrate_level` | `low` / `medium` / `high`，默认 `medium`。 |
| `bitrate` | `providerOptions.….bitrate` | 10-150000 kbps，同时给出时优先于 `bitrate_level`。 |
| `client_token` | 宿主幂等键 | 同一次提交重试不会重复创建任务。 |

未接入 `media_output_destination`、`callback_url`、`callback_args`、`queue_id`：结果统一由宿主轮询并落到平台资源存储。

### 耗时与计费

- 平台默认接收 180 秒以内的源视频。
- 每个版本有独立的渠道模型价格。按目标分辨率和帧率档报价，按实际输出短边、帧率和毫秒时长结算。
- 官方参考 [大模型版](https://docs.volcengine.com/docs/intelligent-processing/enhance-video-generative?lang=zh)、[极速版](https://docs.volcengine.com/docs/intelligent-processing/enhance-video-fast?lang=zh)、[标准版和专业版](https://docs.volcengine.com/docs/intelligent-processing/enhance-video?lang=zh) 和 [计费表](https://docs.volcengine.com/docs/intelligent-processing/video-tool-billing?lang=zh)。

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "volcengine-mediakit",
  "name": "火山 MediaKit 视频画质增强工具",
  "version": "1.1.0",
  "author": "Volcengine / 乐见画布",
  "description": "火山 MediaKit 视频画质增强工具，包含大模型版、极速版、标准版和专业版。",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "MediaKit API Key",
        "required": true
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>",
  "contributes": {
    "providers": [
      {
        "id": "volcengine-mediakit-enhance-video",
        "label": "火山 MediaKit 视频画质增强工具",
        "kind": "processing",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas"
        ],
        "baseUrl": "https://mediakit.cn-beijing.volces.com",
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "videos",
            "type": "media[]",
            "required": true,
            "mapping": "video_url",
            "description": "待增强源视频，仅取第一个。短边 360-1080，长边 360-1920，仅 SDR。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "values": [
              "720p",
              "1080p",
              "2k",
              "4k"
            ],
            "mapping": "resolution",
            "description": "目标分辨率，默认 720p。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "fps / bitrate_level / bitrate",
            "description": "fps 15-120（不填保持原帧率）；bitrate_level low/medium/high；bitrate 10-150000 kbps，优先于 bitrate_level。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$gt": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                0
              ]
            },
            "message": "画质增强需要一个源视频"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools/enhance-video-generative",
          "contentType": "application/json",
          "body": {
            "video_url": {
              "$first": {
                "$map": {
                  "from": {
                    "$ref": "request.videos"
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "resolution": {
              "$coalesce": [
                {
                  "$omitEmpty": {
                    "$lower": {
                      "$ref": "request.resolution"
                    }
                  }
                },
                "720p"
              ]
            },
            "fps": {
              "$omitEmpty": {
                "$toFloat": {
                  "$ref": "request.providerOptions.volcengine-mediakit-enhance-video.fps"
                }
              }
            },
            "bitrate_level": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.volcengine-mediakit-enhance-video.bitrate_level"
              }
            },
            "bitrate": {
              "$if": {
                "condition": {
                  "$gt": [
                    {
                      "$toFloat": {
                        "$ref": "request.providerOptions.volcengine-mediakit-enhance-video.bitrate"
                      }
                    },
                    0
                  ]
                },
                "then": {
                  "$toInt": {
                    "$ref": "request.providerOptions.volcengine-mediakit-enhance-video.bitrate"
                  }
                }
              }
            },
            "client_token": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/api/v1/tasks/{{taskId}}"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.error.code"
              }
            ]
          },
          "videos": {
            "$ref": "response.result.video_url"
          },
          "usage": {
            "$omitEmpty": {
              "outputDurationSeconds": {
                "$ref": "response.result.duration"
              },
              "outputResolution": {
                "$ref": "response.result.resolution"
              },
              "outputFps": {
                "$ref": "response.result.fps"
              }
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "resultEphemeral": true
        }
      },
      {
        "id": "volcengine-mediakit-enhance-video-fast",
        "label": "火山 MediaKit 画质增强（极速版）",
        "kind": "processing",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://mediakit.cn-beijing.volces.com",
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "videos",
            "type": "media[]",
            "required": true,
            "mapping": "video_url",
            "description": "待增强源视频，仅取第一个。短边 360–1440，长边 360–2560。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "values": [
              "720p",
              "1080p",
              "2k",
              "4k"
            ],
            "mapping": "resolution",
            "description": "目标高清分辨率。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "fps / bitrate_level / bitrate",
            "description": "fps 15-120（不填保持原帧率）；bitrate_level low/medium/high；bitrate 10-150000 kbps，优先于 bitrate_level。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$gt": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                0
              ]
            },
            "message": "画质增强需要一个源视频"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools/enhance-video-fast",
          "contentType": "application/json",
          "body": {
            "video_url": {
              "$first": {
                "$map": {
                  "from": {
                    "$ref": "request.videos"
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "resolution": {
              "$coalesce": [
                {
                  "$omitEmpty": {
                    "$lower": {
                      "$ref": "request.resolution"
                    }
                  }
                },
                "720p"
              ]
            },
            "fps": {
              "$omitEmpty": {
                "$toFloat": {
                  "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-fast.fps"
                }
              }
            },
            "bitrate_level": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-fast.bitrate_level"
              }
            },
            "bitrate": {
              "$if": {
                "condition": {
                  "$gt": [
                    {
                      "$toFloat": {
                        "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-fast.bitrate"
                      }
                    },
                    0
                  ]
                },
                "then": {
                  "$toInt": {
                    "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-fast.bitrate"
                  }
                }
              }
            },
            "client_token": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/api/v1/tasks/{{taskId}}"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.error.code"
              }
            ]
          },
          "videos": {
            "$ref": "response.result.video_url"
          },
          "usage": {
            "$omitEmpty": {
              "outputDurationSeconds": {
                "$ref": "response.result.duration"
              },
              "outputResolution": {
                "$ref": "response.result.resolution"
              },
              "outputFps": {
                "$ref": "response.result.fps"
              }
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "resultEphemeral": true
        }
      },
      {
        "id": "volcengine-mediakit-enhance-video-standard",
        "label": "火山 MediaKit 画质增强（标准版）",
        "kind": "processing",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://mediakit.cn-beijing.volces.com",
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "videos",
            "type": "media[]",
            "required": true,
            "mapping": "video_url",
            "description": "待增强源视频，仅取第一个。短边 360–1440，长边 360–2560。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "values": [
              "720p",
              "1080p",
              "2k",
              "4k",
              "6k",
              "8k"
            ],
            "mapping": "resolution",
            "description": "目标高清分辨率。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "fps / bitrate_level / bitrate",
            "description": "fps 15-120（不填保持原帧率）；bitrate_level low/medium/high；bitrate 10-150000 kbps，优先于 bitrate_level。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$gt": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                0
              ]
            },
            "message": "画质增强需要一个源视频"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools/enhance-video",
          "contentType": "application/json",
          "body": {
            "tool_version": "standard",
            "video_url": {
              "$first": {
                "$map": {
                  "from": {
                    "$ref": "request.videos"
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "resolution": {
              "$coalesce": [
                {
                  "$omitEmpty": {
                    "$lower": {
                      "$ref": "request.resolution"
                    }
                  }
                },
                "720p"
              ]
            },
            "fps": {
              "$omitEmpty": {
                "$toFloat": {
                  "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-standard.fps"
                }
              }
            },
            "bitrate_level": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-standard.bitrate_level"
              }
            },
            "bitrate": {
              "$if": {
                "condition": {
                  "$gt": [
                    {
                      "$toFloat": {
                        "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-standard.bitrate"
                      }
                    },
                    0
                  ]
                },
                "then": {
                  "$toInt": {
                    "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-standard.bitrate"
                  }
                }
              }
            },
            "client_token": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/api/v1/tasks/{{taskId}}"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.error.code"
              }
            ]
          },
          "videos": {
            "$ref": "response.result.video_url"
          },
          "usage": {
            "$omitEmpty": {
              "outputDurationSeconds": {
                "$ref": "response.result.duration"
              },
              "outputResolution": {
                "$ref": "response.result.resolution"
              },
              "outputFps": {
                "$ref": "response.result.fps"
              }
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "resultEphemeral": true
        }
      },
      {
        "id": "volcengine-mediakit-enhance-video-professional",
        "label": "火山 MediaKit 画质增强（专业版）",
        "kind": "processing",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://mediakit.cn-beijing.volces.com",
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "videos",
            "type": "media[]",
            "required": true,
            "mapping": "video_url",
            "description": "待增强源视频，仅取第一个。短边 360–1440，长边 360–2560。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "values": [
              "720p",
              "1080p",
              "2k",
              "4k",
              "6k",
              "8k"
            ],
            "mapping": "resolution",
            "description": "目标高清分辨率。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "fps / bitrate_level / bitrate",
            "description": "fps 15-120（不填保持原帧率）；bitrate_level low/medium/high；bitrate 10-150000 kbps，优先于 bitrate_level。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$gt": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                0
              ]
            },
            "message": "画质增强需要一个源视频"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools/enhance-video",
          "contentType": "application/json",
          "body": {
            "tool_version": "professional",
            "video_url": {
              "$first": {
                "$map": {
                  "from": {
                    "$ref": "request.videos"
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "resolution": {
              "$coalesce": [
                {
                  "$omitEmpty": {
                    "$lower": {
                      "$ref": "request.resolution"
                    }
                  }
                },
                "720p"
              ]
            },
            "fps": {
              "$omitEmpty": {
                "$toFloat": {
                  "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-professional.fps"
                }
              }
            },
            "bitrate_level": {
              "$omitEmpty": {
                "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-professional.bitrate_level"
              }
            },
            "bitrate": {
              "$if": {
                "condition": {
                  "$gt": [
                    {
                      "$toFloat": {
                        "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-professional.bitrate"
                      }
                    },
                    0
                  ]
                },
                "then": {
                  "$toInt": {
                    "$ref": "request.providerOptions.volcengine-mediakit-enhance-video-professional.bitrate"
                  }
                }
              }
            },
            "client_token": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/api/v1/tasks/{{taskId}}"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.error.code"
              }
            ]
          },
          "videos": {
            "$ref": "response.result.video_url"
          },
          "usage": {
            "$omitEmpty": {
              "outputDurationSeconds": {
                "$ref": "response.result.duration"
              },
              "outputResolution": {
                "$ref": "response.result.resolution"
              },
              "outputFps": {
                "$ref": "response.result.fps"
              }
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "resultEphemeral": true
        }
      }
    ]
  }
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
