# 腾讯云 VOD VS 接口

创建任务为 `POST /`，`X-TC-Action: CreateAigcVideoTask`；轮询为 `POST /`，`X-TC-Action: DescribeTaskDetail`。域名固定为 `vod.tencentcloudapi.com`，版本 `2018-07-17`，区域 `ap-guangzhou`，采用 TC3 签名。轮询使用渠道内的 `SubAppId` 与上游任务 ID，不重新创建任务。以 `FINISH` 和明确的 `ErrCode=0` 确认完成，仅提取主视频。

查询任务详情的 `WAITING` 对应上游排队，`PROCESSING` 对应视频生成。创建接口仅返回任务 ID 时，等待回查确认当前阶段。

宿主限制参考素材为可公网访问的受策略约束链接；支持文生视频、首帧、首尾帧和全模态参考。2.0 系列固定时长 4–15 秒；2.5 支持 4–30 秒，首帧模式须选择自适应画幅。2.0 支持 480P/720P/1080P/4K，2.0-fast/mini 支持 480P/720P，2.5 支持 480P/720P/1080P。

VS 2.5 的视频编辑使用一条 4–30 秒的原片。宿主将操作映射为 `omni_reference_task_type=edit`、`OutputConfig.Duration=-1` 和 `OutputConfig.AspectRatio=adaptive`，平台用原片时长估算生成用量。VS 2.5 的全能参考使用 `omni_reference_task_type=reference`，画幅和时长由调用方设置。

平台支持短剧参考图编号与带人脸参考图静默登记虚拟人像。

官方接口：[创建 AIGC 视频](https://cloud.tencent.com/document/api/266/126239) · [查询任务详情](https://cloud.tencent.com/document/api/266/33431)。

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "tencent-vod-vs",
  "name": "腾讯云 VOD VS 直连",
  "version": "1.0.5",
  "author": "乐见画布",
  "description": "管理员配置腾讯云点播，自主直连 VS 视频生成，不经过源点动力。",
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
        "id": "tencent-vod-vs",
        "videoReferences": {
          "layout": "tencent-file-infos",
          "token": "参考图{n}",
          "dramaTailFrame": "reference-image",
          "framePolicy": {
            "requireFirstFrame": true,
            "exclusiveFrames": true,
            "operations": [
              "image_to_video",
              "first_last_frame"
            ]
          }
        },
        "label": "腾讯云 VOD VS 直连",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://vod.tencentcloudapi.com",
        "auth": {
          "type": "tc3",
          "field": "apiKey",
          "secretField": "secretKey",
          "service": "vod"
        },
        "requiresPublicMediaUrls": true,
        "detachedPolling": true,
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "ModelVersion",
            "description": "VS 2.0、2.0-fast、2.0-mini 或 2.5。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "Prompt",
            "description": "视频提示词。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "FileInfos",
            "description": "首帧、尾帧或参考图片。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "required": false,
            "mapping": "FileInfos",
            "description": "参考视频。"
          },
          {
            "name": "audios",
            "type": "media[]",
            "required": false,
            "mapping": "FileInfos",
            "description": "参考音频。"
          },
          {
            "name": "duration",
            "type": "integer",
            "required": false,
            "mapping": "OutputConfig.Duration",
            "description": "秒数或自动时长。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "OutputConfig.AspectRatio",
            "description": "输出画幅。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "mapping": "OutputConfig.Resolution",
            "description": "输出分辨率。"
          },
          {
            "name": "generateAudio",
            "type": "boolean",
            "required": false,
            "mapping": "OutputConfig.AudioGeneration",
            "description": "是否生成音频。"
          },
          {
            "name": "watermark",
            "type": "boolean",
            "required": false,
            "mapping": "OutputConfig.LogoAdd",
            "description": "是否添加水印。"
          },
          {
            "name": "seed",
            "type": "integer",
            "required": false,
            "mapping": "providerOptions.tencent-vod-vs.seed",
            "description": "随机种子，写入 OutputConfig.Seed。"
          },
          {
            "name": "omni_reference_task_type",
            "type": "string",
            "required": false,
            "mapping": "providerOptions.tencent-vod-vs.omni_reference_task_type",
            "description": "全模态任务类型：auto、reference 或 edit（edit 仅限 VS 2.5）。"
          },
          {
            "name": "bitrate_mode",
            "type": "string",
            "required": false,
            "mapping": "providerOptions.tencent-vod-vs.bitrate_mode",
            "description": "码率模式，仅支持 high。"
          },
          {
            "name": "return_last_frame",
            "type": "boolean",
            "required": false,
            "mapping": "providerOptions.tencent-vod-vs.return_last_frame",
            "description": "是否返回生成视频尾帧。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "X-TC-Action": "CreateAigcVideoTask",
            "X-TC-Version": "2018-07-17",
            "X-TC-Region": "ap-guangzhou"
          },
          "body": {
            "$ref": "request.extra.tencentVod"
          }
        },
        "poll": {
          "method": "POST",
          "path": "/",
          "originPath": true,
          "contentType": "application/json",
          "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "X-TC-Action": "DescribeTaskDetail",
            "X-TC-Version": "2018-07-17",
            "X-TC-Region": "ap-guangzhou"
          },
          "body": {
            "TaskId": {
              "$ref": "taskId"
            },
            "SubAppId": {
              "$ref": "request.extra.tencentVodAppId"
            }
          }
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.Response.TaskId"
              },
              {
                "$ref": "response.Response.AigcVideoTask.TaskId"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$switch": {
              "cases": [
                {
                  "when": {
                    "$and": [
                      {
                        "$eq": [
                          {
                            "$ref": "response.Response.AigcVideoTask.Status"
                          },
                          "FINISH"
                        ]
                      },
                      {
                        "$eq": [
                          {
                            "$ref": "response.Response.AigcVideoTask.ErrCode"
                          },
                          0
                        ]
                      }
                    ]
                  },
                  "then": "succeeded"
                },
                {
                  "when": {
                    "$eq": [
                      {
                        "$coalesce": [
                          {
                            "$ref": "response.Response.Status"
                          },
                          {
                            "$ref": "response.Response.AigcVideoTask.Status"
                          }
                        ]
                      },
                      "WAITING"
                    ]
                  },
                  "then": "pending"
                },
                {
                  "when": {
                    "$eq": [
                      {
                        "$coalesce": [
                          {
                            "$ref": "response.Response.Status"
                          },
                          {
                            "$ref": "response.Response.AigcVideoTask.Status"
                          }
                        ]
                      },
                      "PROCESSING"
                    ]
                  },
                  "then": "processing"
                },
                {
                  "when": {
                    "$ref": "response.Response.TaskId"
                  },
                  "then": "pending"
                }
              ],
              "default": "failed"
            }
          },
          "stage": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$coalesce": [
                      {
                        "$ref": "response.Response.Status"
                      },
                      {
                        "$ref": "response.Response.AigcVideoTask.Status"
                      }
                    ]
                  },
                  "WAITING"
                ]
              },
              "then": "上游排队中"
            }
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.Response.Error.Message"
              },
              {
                "$ref": "response.Response.AigcVideoTask.Message"
              },
              "腾讯云点播未返回有效的视频任务结果"
            ]
          },
          "errorPaths": [
            "Response.Error",
            "Response.AigcVideoTask.ErrCode"
          ],
          "videos": {
            "$if": {
              "condition": {
                "$and": [
                  {
                    "$eq": [
                      {
                        "$ref": "response.Response.AigcVideoTask.Status"
                      },
                      "FINISH"
                    ]
                  },
                  {
                    "$eq": [
                      {
                        "$ref": "response.Response.AigcVideoTask.ErrCode"
                      },
                      0
                    ]
                  }
                ]
              },
              "then": {
                "$first": {
                  "$map": {
                    "from": {
                      "$filter": {
                        "from": {
                          "$ref": "response.Response.AigcVideoTask.Output.FileInfos"
                        },
                        "as": "file",
                        "where": {
                          "$and": [
                            {
                              "$not": {
                                "$ref": "file.UsageType"
                              }
                            },
                            {
                              "$in": [
                                {
                                  "$lower": {
                                    "$ref": "file.FileType"
                                  }
                                },
                                [
                                  "",
                                  "mp4",
                                  "mov",
                                  "webm",
                                  "mkv",
                                  "flv",
                                  "m3u8"
                                ]
                              ]
                            },
                            {
                              "$ref": "file.FileUrl"
                            }
                          ]
                        }
                      }
                    },
                    "as": "file",
                    "in": {
                      "$ref": "file.FileUrl"
                    }
                  }
                }
              },
              "else": null
            }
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
