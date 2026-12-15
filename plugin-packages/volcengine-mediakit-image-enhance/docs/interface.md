# 接口说明

插件通过 `POST /api/v1/tools-sync/enhance-image` 同步提交一张图片，使用 MediaKit Bearer API Key。选择协议决定 `tool_version`，所选倍率写入 `multiple`。源文件须是火山可读的 PNG、JPEG 或 WebP，大小最多 10 MB。报价和提交均按原图实际尺寸校验所选版本的尺寸上限。

成功时从 `result.image_url` 获取结果并由画布归档。 [接口文档](https://docs.volcengine.com/docs/intelligent-processing/enhance-image?lang=zh) · [版本输入输出限制](https://docs.volcengine.com/docs/intelligent-processing/enhance-image-guide?lang=zh)

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "volcengine-mediakit-image-enhance",
  "name": "火山 MediaKit 图片画质增强",
  "version": "1.0.0",
  "author": "Volcengine / 乐见画布",
  "description": "火山 MediaKit 图像画质增强，提供标准版、专业版和大模型增强版。",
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
        "id": "volcengine-mediakit-enhance-image-standard",
        "label": "火山 MediaKit 图片增强（标准版）",
        "kind": "processing",
        "capabilities": [
          "image"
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
        "imageParameters": [
          {
            "name": "multiple",
            "label": "放大倍数",
            "type": "number",
            "values": [
              1.5,
              2
            ],
            "required": true,
            "binding": "providerOptions.volcengine-mediakit-enhance-image-standard.multiple"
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
            "message": "火山 MediaKit 图片增强需要一张源图片"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools-sync/enhance-image",
          "contentType": "application/json",
          "body": {
            "image_url": {
              "$ref": "request.images.0.url"
            },
            "tool_version": "standard",
            "multiple": {
              "$ref": "request.providerOptions.volcengine-mediakit-enhance-image-standard.multiple"
            }
          }
        },
        "response": {
          "taskIdPaths": [
            "task_id"
          ],
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.success"
                  },
                  true
                ]
              },
              "then": "succeeded",
              "else": "failed"
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "messagePaths": [
            "error.message",
            "error.code"
          ],
          "resultUrlPaths": [
            "result.image_url"
          ],
          "resultKind": "image",
          "resultEphemeral": true
        }
      },
      {
        "id": "volcengine-mediakit-enhance-image-professional",
        "label": "火山 MediaKit 图片增强（专业版）",
        "kind": "processing",
        "capabilities": [
          "image"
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
        "imageParameters": [
          {
            "name": "multiple",
            "label": "放大倍数",
            "type": "number",
            "values": [
              1.5,
              2
            ],
            "required": true,
            "binding": "providerOptions.volcengine-mediakit-enhance-image-professional.multiple"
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
            "message": "火山 MediaKit 图片增强需要一张源图片"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools-sync/enhance-image",
          "contentType": "application/json",
          "body": {
            "image_url": {
              "$ref": "request.images.0.url"
            },
            "tool_version": "professional",
            "multiple": {
              "$ref": "request.providerOptions.volcengine-mediakit-enhance-image-professional.multiple"
            }
          }
        },
        "response": {
          "taskIdPaths": [
            "task_id"
          ],
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.success"
                  },
                  true
                ]
              },
              "then": "succeeded",
              "else": "failed"
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "messagePaths": [
            "error.message",
            "error.code"
          ],
          "resultUrlPaths": [
            "result.image_url"
          ],
          "resultKind": "image",
          "resultEphemeral": true
        }
      },
      {
        "id": "volcengine-mediakit-enhance-image-max",
        "label": "火山 MediaKit 图片增强（大模型增强版）",
        "kind": "processing",
        "capabilities": [
          "image"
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
        "imageParameters": [
          {
            "name": "multiple",
            "label": "放大倍数",
            "type": "number",
            "values": [
              1.5,
              2
            ],
            "required": true,
            "binding": "providerOptions.volcengine-mediakit-enhance-image-max.multiple"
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
            "message": "火山 MediaKit 图片增强需要一张源图片"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/tools-sync/enhance-image",
          "contentType": "application/json",
          "body": {
            "image_url": {
              "$ref": "request.images.0.url"
            },
            "tool_version": "max",
            "multiple": {
              "$ref": "request.providerOptions.volcengine-mediakit-enhance-image-max.multiple"
            }
          }
        },
        "response": {
          "taskIdPaths": [
            "task_id"
          ],
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.success"
                  },
                  true
                ]
              },
              "then": "succeeded",
              "else": "failed"
            }
          },
          "errorPaths": [
            "error.code"
          ],
          "messagePaths": [
            "error.message",
            "error.code"
          ],
          "resultUrlPaths": [
            "result.image_url"
          ],
          "resultKind": "image",
          "resultEphemeral": true
        }
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
