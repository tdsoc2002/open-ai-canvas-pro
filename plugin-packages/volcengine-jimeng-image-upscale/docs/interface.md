# 接口说明

插件通过火山引擎视觉 API 的 `POST /api/common/v3/submit_task_v2` 提交任务，用 `POST /api/common/v3/get_result_v2` 查询，使用具备智能视觉（`cv`）权限的火山 IAM API Key 作 Bearer 鉴权。提交固定 `req_key=jimeng_i2i_seed3_tilesr_cvtob` 和目标 `resolution=4k` 或 `8k`，默认 4K。源图须为一张 JPEG 或 PNG，文件最多 4.7 MB，宽高均不得超过 4096，宽高比在 1:3 到 3:1 之间。 [火山视觉 API Key 调用说明](https://docs.volcengine.com/docs/aigc-ai-zhongtaigongyongwendang/api-key-usage-guide?lang=zh)

查询复用原任务 ID。上游返回结果后由画布归档。 [即梦智能超清接口文档](https://docs.volcengine.com/docs/jimeng-ai/jimeng-ai-smart-ultra-hd-interface-documentation?lang=zh)

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "volcengine-jimeng-image-upscale",
  "name": "即梦智能超清",
  "version": "1.0.1",
  "author": "Volcengine / 乐见画布",
  "description": "将画布图片增强到 4K 或 8K。",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "火山 IAM API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "volcengine-jimeng-image-upscale",
        "label": "即梦智能超清",
        "kind": "processing",
        "capabilities": [
          "image"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://openapi.cv.volces.com",
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "imageParameters": [
          {
            "name": "targetResolution",
            "label": "目标分辨率",
            "type": "string",
            "values": [
              "4k",
              "8k"
            ],
            "default": "4k",
            "required": true,
            "pricing": true,
            "binding": "providerOptions.volcengine-jimeng-image-upscale.resolution"
          }
        ],
        "validations": [
          {
            "assert": {
              "$eq": [
                {
                  "$len": {
                    "$ref": "request.images"
                  }
                },
                1
              ]
            },
            "message": "即梦智能超清需要一张源图片"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/common/v3/submit_task_v2",
          "originPath": true,
          "contentType": "application/json",
          "body": {
            "req_key": "jimeng_i2i_seed3_tilesr_cvtob",
            "resolution": {
              "$ref": "request.providerOptions.volcengine-jimeng-image-upscale.resolution"
            },
            "binary_data_base64": {
              "$if": {
                "condition": {
                  "$ref": "request.images.0.dataUrl"
                },
                "then": [
                  {
                    "$dataPayload": {
                      "$ref": "request.images.0.dataUrl"
                    }
                  }
                ]
              }
            },
            "image_urls": {
              "$if": {
                "condition": {
                  "$not": {
                    "$ref": "request.images.0.dataUrl"
                  }
                },
                "then": [
                  {
                    "$ref": "request.images.0.url"
                  }
                ]
              }
            }
          }
        },
        "poll": {
          "method": "POST",
          "path": "/api/common/v3/get_result_v2",
          "originPath": true,
          "contentType": "application/json",
          "body": {
            "req_key": "jimeng_i2i_seed3_tilesr_cvtob",
            "task_id": {
              "$ref": "taskId"
            },
            "req_json": "{\"return_url\":true}"
          }
        },
        "response": {
          "taskIdPaths": [
            "data.task_id"
          ],
          "status": {
            "$switch": {
              "cases": [
                {
                  "when": {
                    "$ne": [
                      {
                        "$toString": {
                          "$ref": "response.code"
                        }
                      },
                      "10000"
                    ]
                  },
                  "then": "failed"
                },
                {
                  "when": {
                    "$in": [
                      {
                        "$ref": "response.data.status"
                      },
                      [
                        "not_found",
                        "expired"
                      ]
                    ]
                  },
                  "then": "failed"
                }
              ],
              "default": {
                "$coalesce": [
                  {
                    "$ref": "response.data.status"
                  },
                  "pending"
                ]
              }
            }
          },
          "messagePaths": [
            "message"
          ],
          "images": {
            "$coalesce": [
              {
                "$ref": "response.data.image_urls"
              },
              {
                "$ref": "response.data.binary_data_base64"
              }
            ]
          },
          "resultEphemeral": true
        }
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
