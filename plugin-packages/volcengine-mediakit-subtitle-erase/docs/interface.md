# 火山 MediaKit 字幕擦除接口

- 智能去字幕通过 `POST /api/v1/tools/erase-video-subtitle` 创建任务，提交 `video_url` 和宿主幂等键 `client_token`。
- 框选去字幕通过 `POST /api/v1/tools/erase-video-subtitle-pro` 创建任务，额外提交 `mode=Text` 及 `erase_ratio_location` 中的一组归一化矩形坐标。仅处理矩形内的文字。
- 任务按 `GET /api/v1/tasks/{{taskId}}` 轮询。完成后宿主下载并持久化 `result.video_url`，临时链接有效期为 24 小时。
- 源视频最高 2K，输出 MP4 最高 1080P。开发环境沿用视频处理的 180 秒上限。平台在提交前检查源资源访问权限、状态和时长。
- 价格档按 `erase_subtitles` 操作配置。整段处理按输出时长计费，平台按源视频时长预扣，按实际输出时长结算。

[火山引擎字幕擦除 API](https://docs.volcengine.com/docs/intelligent-processing/erase-video-subtitle?lang=zh) · [精细化字幕擦除 API](https://docs.volcengine.com/docs/intelligent-processing/erase-video-subtitle-pro?lang=zh) · [火山引擎计费说明](https://docs.volcengine.com/docs/intelligent-processing/video-tool-billing?lang=zh)

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "volcengine-mediakit-subtitle-erase",
  "name": "火山 MediaKit 字幕擦除",
  "version": "1.1.0",
  "author": "Volcengine / 乐见画布",
  "description": "使用标准版自动擦除硬字幕，或使用精细化版擦除框选区域。",
  "enabled": false,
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
  "contributes": {
    "providers": [
      {
        "id": "volcengine-mediakit-erase-video-subtitle",
        "label": "火山 MediaKit 字幕擦除（标准版）",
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
            "description": "一个需要擦除硬字幕的源视频，最高 2K。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$eq": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                1
              ]
            },
            "message": "字幕擦除需要且只能提交一个源视频"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools/erase-video-subtitle",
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
        "id": "volcengine-mediakit-erase-video-subtitle-pro",
        "label": "火山 MediaKit 字幕擦除（框选）",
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
            "description": "需要框选擦除字幕的源视频。"
          },
          {
            "name": "erase_ratio_location",
            "type": "object[]",
            "required": true,
            "mapping": "erase_ratio_location",
            "description": "相对视频画面的归一化矩形。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$eq": [
                {
                  "$len": {
                    "$ref": "request.videos"
                  }
                },
                1
              ]
            },
            "message": "字幕擦除需要且只能提交一个源视频"
          },
          {
            "assert": {
              "$eq": [
                {
                  "$len": {
                    "$ref": "request.providerOptions.volcengine-mediakit-erase-video-subtitle-pro.erase_ratio_location"
                  }
                },
                1
              ]
            },
            "message": "框选去字幕需要一个有效区域"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools/erase-video-subtitle-pro",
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
            "client_token": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            },
            "mode": "Text",
            "erase_ratio_location": {
              "$ref": "request.providerOptions.volcengine-mediakit-erase-video-subtitle-pro.erase_ratio_location"
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/api/v1/tasks/{{taskId}}"
        },
        "response": {
          "taskIdPaths": [
            "task_id"
          ],
          "statusPaths": [
            "status"
          ],
          "messagePaths": [
            "error.message",
            "error.code"
          ],
          "videos": {
            "$ref": "response.result.video_url"
          },
          "usage": {
            "$omitEmpty": {
              "outputDurationSeconds": {
                "$ref": "response.result.duration"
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
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
