# 腾讯云 MPS 接口

服务端使用 TC3 签名，调用固定域名 `mps.tencentcloudapi.com` 和 API 版本 `2019-06-12`。源素材通过厂商可访问的 URL 交付，每次提交使用独立的 COS 输出目录。

图片超分用 `ProcessImage` 提交 `AdvancedSuperResolutionConfig`，采用 `ultra` 和倍率模式，将所选倍率写入 `Percent`。通过 `DescribeImageTaskDetail` 回查，读取成功子任务的 COS 对象并归档 PNG。 [图片增强](https://cloud.tencent.com/document/product/862/132592) · [查询图片处理任务](https://cloud.tencent.com/document/api/862/118509)

视频用 `ProcessMedia` 提交 `SessionId` 和处理模板 ID。画质增强传入 `MediaProcessTask.TranscodeTaskSet[].Definition`，去字幕传入 `SmartEraseTask.Definition`。通过 `DescribeTaskDetail` 轮询同一个任务，按子任务状态和返回的 COS 对象定位主 MP4。按秒计费时以源视频时长预扣，实际输出时长用于结算。 [发起媒体处理](https://cloud.tencent.com/document/api/862/37578) · [查询任务详情](https://cloud.tencent.com/document/api/862/37614)

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "tencent-mps",
  "name": "腾讯云 MPS 媒体处理",
  "version": "1.1.0",
  "author": "乐见画布",
  "description": "腾讯云 MPS 图片超分、视频画质增强和硬字幕擦除。",
  "enabled": false,
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "runtime": {
    "backend": "declarative"
  },
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "SecretId",
        "required": true
      },
      {
        "name": "secretKey",
        "type": "secret",
        "label": "SecretKey",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "tencent-mps-image-upscale",
        "label": "腾讯云 MPS 图片超分",
        "kind": "processing",
        "capabilities": [
          "image"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://mps.tencentcloudapi.com",
        "auth": {
          "type": "tc3",
          "field": "apiKey",
          "secretField": "secretKey",
          "service": "mps"
        },
        "requiresPublicMediaUrls": true,
        "detachedPolling": true,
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
            "pricing": true,
            "binding": "providerOptions.tencent-mps-image-upscale.multiple"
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
            "message": "腾讯云 MPS 图片超分需要一张源图片"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "X-TC-Action": "ProcessImage",
            "X-TC-Version": "2019-06-12"
          },
          "body": {
            "InputInfo": {
              "Type": "URL",
              "UrlInputInfo": {
                "Url": {
                  "$ref": "request.images.0.url"
                }
              }
            },
            "OutputStorage": {
              "Type": "COS",
              "CosOutputStorage": {
                "Bucket": {
                  "$ref": "request.extra.tencentMPS.bucket"
                },
                "Region": {
                  "$ref": "request.extra.tencentMPS.region"
                }
              }
            },
            "OutputDir": {
              "$ref": "request.extra.tencentMPS.outputDir"
            },
            "OutputPath": "result.{format}",
            "ImageTask": {
              "EncodeConfig": {
                "Format": "PNG"
              },
              "EnhanceConfig": {
                "AdvancedSuperResolutionConfig": {
                  "Switch": "ON",
                  "Type": "ultra",
                  "Mode": "percent",
                  "Percent": {
                    "$ref": "request.providerOptions.tencent-mps-image-upscale.multiple"
                  }
                }
              }
            }
          }
        },
        "poll": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "X-TC-Action": "DescribeImageTaskDetail",
            "X-TC-Version": "2019-06-12"
          },
          "body": {
            "TaskId": {
              "$ref": "taskId"
            }
          }
        },
        "response": {
          "taskIdPaths": [
            "Response.TaskId"
          ],
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.Response.Status"
                  },
                  "FINISH"
                ]
              },
              "then": "succeeded",
              "else": {
                "$ref": "response.Response.Status"
              }
            }
          },
          "errorPaths": [
            "Response.Error",
            "Response.ErrCode",
            "Response.ErrMsg"
          ],
          "messagePaths": [
            "Response.Error.Message",
            "Response.Message",
            "Response.ErrMsg"
          ]
        }
      },
      {
        "id": "tencent-mps-enhance-video",
        "label": "腾讯云 MPS 画质增强",
        "kind": "processing",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://mps.tencentcloudapi.com",
        "auth": {
          "type": "tc3",
          "field": "apiKey",
          "secretField": "secretKey",
          "service": "mps"
        },
        "requiresPublicMediaUrls": true,
        "detachedPolling": true,
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "Definition",
            "description": "音视频增强模板 ID。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "required": true,
            "mapping": "InputInfo",
            "description": "一个源视频。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "X-TC-Action": "ProcessMedia",
            "X-TC-Version": "2019-06-12"
          },
          "body": {
            "InputInfo": {
              "Type": "URL",
              "UrlInputInfo": {
                "Url": {
                  "$ref": "request.videos.0.value"
                }
              }
            },
            "OutputStorage": {
              "Type": "COS",
              "CosOutputStorage": {
                "Bucket": {
                  "$ref": "request.extra.tencentMPS.bucket"
                },
                "Region": {
                  "$ref": "request.extra.tencentMPS.region"
                }
              }
            },
            "OutputDir": {
              "$ref": "request.extra.tencentMPS.outputDir"
            },
            "SessionId": {
              "$ref": "request.extra.idempotencyKey"
            },
            "MediaProcessTask": {
              "TranscodeTaskSet": [
                {
                  "Definition": {
                    "$ref": "request.extra.tencentMPS.definition"
                  },
                  "OutputObjectPath": "result.{format}"
                }
              ]
            }
          }
        },
        "poll": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "X-TC-Action": "DescribeTaskDetail",
            "X-TC-Version": "2019-06-12"
          },
          "body": {
            "TaskId": {
              "$ref": "taskId"
            }
          }
        },
        "response": {
          "taskIdPaths": [
            "Response.TaskId",
            "Response.WorkflowTask.TaskId",
            "Response.ScheduleTask.TaskId"
          ],
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.Response.Status"
                  },
                  "FINISH"
                ]
              },
              "then": "succeeded",
              "else": {
                "$ref": "response.Response.Status"
              }
            }
          },
          "errorPaths": [
            "Response.Error",
            "Response.WorkflowTask.ErrCode",
            "Response.ScheduleTask.ErrCode"
          ],
          "messagePaths": [
            "Response.Error.Message",
            "Response.WorkflowTask.Message",
            "Response.ScheduleTask.Message"
          ]
        }
      },
      {
        "id": "tencent-mps-erase-subtitles",
        "label": "腾讯云 MPS 去字幕",
        "kind": "processing",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://mps.tencentcloudapi.com",
        "auth": {
          "type": "tc3",
          "field": "apiKey",
          "secretField": "secretKey",
          "service": "mps"
        },
        "requiresPublicMediaUrls": true,
        "detachedPolling": true,
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "Definition",
            "description": "字幕擦除模板 ID。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "required": true,
            "mapping": "InputInfo",
            "description": "一个源视频。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "X-TC-Action": "ProcessMedia",
            "X-TC-Version": "2019-06-12"
          },
          "body": {
            "InputInfo": {
              "Type": "URL",
              "UrlInputInfo": {
                "Url": {
                  "$ref": "request.videos.0.value"
                }
              }
            },
            "OutputStorage": {
              "Type": "COS",
              "CosOutputStorage": {
                "Bucket": {
                  "$ref": "request.extra.tencentMPS.bucket"
                },
                "Region": {
                  "$ref": "request.extra.tencentMPS.region"
                }
              }
            },
            "OutputDir": {
              "$ref": "request.extra.tencentMPS.outputDir"
            },
            "SessionId": {
              "$ref": "request.extra.idempotencyKey"
            },
            "SmartEraseTask": {
              "Definition": {
                "$ref": "request.extra.tencentMPS.definition"
              },
              "OutputObjectPath": "result.{format}"
            }
          }
        },
        "poll": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "X-TC-Action": "DescribeTaskDetail",
            "X-TC-Version": "2019-06-12"
          },
          "body": {
            "TaskId": {
              "$ref": "taskId"
            }
          }
        },
        "response": {
          "taskIdPaths": [
            "Response.TaskId",
            "Response.WorkflowTask.TaskId",
            "Response.ScheduleTask.TaskId"
          ],
          "status": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$ref": "response.Response.Status"
                  },
                  "FINISH"
                ]
              },
              "then": "succeeded",
              "else": {
                "$ref": "response.Response.Status"
              }
            }
          },
          "errorPaths": [
            "Response.Error",
            "Response.WorkflowTask.ErrCode",
            "Response.ScheduleTask.ErrCode"
          ],
          "messagePaths": [
            "Response.Error.Message",
            "Response.WorkflowTask.Message",
            "Response.ScheduleTask.Message"
          ]
        }
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
