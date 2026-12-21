# 源点动力 TD · Seedance 2.5 接口字段

## 协议身份

- 插件 ID：`tack2ai-seedance-25-td`。
- Provider ID：`tack2ai-seedance-25-td`。
- 能力：`video`。
- 默认 Base URL：`https://ai.tack2ai.cn`。
- 鉴权驱动：`bearer`。
- 创建：`POST /v1/videos`。
- 查询：`GET /v1/videos/{{taskId}}`。

## 配置字段

| 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `apiKey` | secret | 是 | API Key |

## 统一字段映射

| 统一字段 | 类型 | 必填 | 上游映射 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | `model` | 视频模型 ID。 |
| `prompt` | string | 否 | `prompt` | 提示词和参考素材至少提供一项，样片转成片时不传。 |
| `images` | media[] | 否 | `first/last/reference image` | 显式 role 图片输入。 |
| `videos` | media[] | 否 | `reference video` | 参考视频。 |
| `audios` | media[] | 否 | `reference audio/voice` | 参考音频或音色。 |
| `duration` | integer | 否 | `duration/seconds` | 时长秒数。 |
| `aspectRatio` | string | 否 | `ratio/aspect_ratio/size` | 画幅比例或尺寸。 |
| `resolution` | string | 否 | `resolution` | 分辨率档位。 |
| `generateAudio` | boolean | 否 | `generate_audio` | 是否生成音频。 |
| `watermark` | boolean | 否 | `watermark` | 水印开关。 |
| `providerOptions` | object | 否 | `provider-specific fields` | 插件命名空间内的厂商扩展字段。 |

## 上游请求模板逐字段清单

下表由插件请求模板生成，覆盖 body、query、headers 和 multipart 文件声明中的每个字段。

| 上游位置 | 值或转换表达式 |
| --- | --- |
| `create.method` | `"POST"` |
| `create.path` | `"/v1/videos"` |
| `create.contentType` | `"application/json"` |
| `create.body.model` | `{"$ref":"request.model"}` |
| `create.body.mode` | `{"$ref":"bindings.mode"}` |
| `create.body.prompt` | `{"$omitEmpty":{"$ref":"request.prompt"}}` |
| `create.body.input` | `{"$omitEmpty":{"$if":{"condition":{"$gt":[{"$len":{"$ref":"bindings.media"}},0]},"then":{"media":{"$map":{"from":{"$ref":"bindings.media"},"as":"item","in":{"type":{"$switch":{"cases":[{"when":{"$eq":[{"$ref":"bindings.mode"},"first_last_frame"]},"then":{"$ref":"item.role"}},{"when":{"$eq":[{"$ref":"item.kind"},"video"]},"then":"reference_video"},{"when":{"$eq":[{"$ref":"item.kind"},"audio"]},"then":"reference_audio"}],"default":"reference_image"}},"url":{"$ref":"item.value"}}}}},"else":null}}}` |
| `create.body.duration` | `{"$omitEmpty":{"$coalesce":[{"$ref":"request.output.duration"},{"$if":{"condition":{"$eq":[{"$trim":{"$ref":"request.extra.videoSeconds"}},"-1"]},"then":-1,"else":null}}]}}` |
| `create.body.resolution` | `{"$omitEmpty":{"$if":{"condition":{"$eq":[{"$lower":{"$ref":"request.output.resolution"}},"2160p"]},"then":"4k","else":{"$lower":{"$ref":"request.output.resolution"}}}}}` |
| `create.body.ratio` | `{"$omitEmpty":{"$if":{"condition":{"$or":[{"$in":[{"$ref":"bindings.mode"},["image_to_video","first_last_frame"]]},{"$in":[{"$coalesce":[{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"},{"$switch":{"cases":[{"when":{"$eq":[{"$ref":"request.operation"},"extend"]},"then":"extend"},{"when":{"$in":[{"$ref":"request.operation"},["inpaint","replace_element","camera_motion","style_transfer"]]},"then":"edit"}],"default":null}}]},["edit","extend"]]}]},"then":"adaptive","else":{"$ref":"request.output.aspectRatio"}}}}` |
| `create.body.parameters.return_last_frame` | `{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"}` |
| `create.body.parameters.output_format` | `{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"}` |
| `create.body.parameters.watermark` | `{"$coalesce":[{"$ref":"request.output.watermark"},{"$ref":"request.watermark"}]}` |
| `create.body.parameters.service_tier` | `{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"}` |
| `create.body.parameters.execution_expires_after` | `{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"}` |
| `create.body.parameters.priority` | `{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.priority"}` |
| `create.body.parameters.generate_audio` | `{"$coalesce":[{"$ref":"request.output.generateAudio"},{"$ref":"request.generateAudio"}]}` |
| `create.body.parameters.omni_reference_task_type` | `{"$coalesce":[{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"},{"$switch":{"cases":[{"when":{"$eq":[{"$ref":"request.operation"},"extend"]},"then":"extend"},{"when":{"$in":[{"$ref":"request.operation"},["inpaint","replace_element","camera_motion","style_transfer"]]},"then":"edit"}],"default":null}}]}` |
| `create.body.parameters.tools` | `{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.tools"}` |
| `create.body.parameters.draft` | `{"$if":{"condition":{"$eq":[{"$ref":"request.videoDraft.create"},true]},"then":true,"else":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.draft"}}}` |
| `create.headers.X-TD-Contract` | `"td.video.v1"` |
| `create.headers.Idempotency-Key` | `{"$omitEmpty":{"$ref":"request.extra.idempotencyKey"}}` |
| `create.headers.X-Canvas-Task-ID` | `{"$omitEmpty":{"$ref":"request.extra.idempotencyKey"}}` |
| `finalizeDraft.method` | `"POST"` |
| `finalizeDraft.path` | `"/v1/videos"` |
| `finalizeDraft.contentType` | `"application/json"` |
| `finalizeDraft.body.model` | `{"$ref":"request.model"}` |
| `finalizeDraft.body.draft_task_id` | `{"$ref":"request.videoDraft.taskId"}` |
| `finalizeDraft.body.resolution` | `{"$if":{"condition":{"$eq":[{"$lower":{"$ref":"request.output.resolution"}},"2160p"]},"then":"4k","else":{"$lower":{"$ref":"request.output.resolution"}}}}` |
| `finalizeDraft.body.parameters` | `{"$omitEmpty":{"return_last_frame":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"},"output_format":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"},"watermark":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"},"service_tier":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"},"execution_expires_after":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"},"priority":{"$ref":"request.providerOptions.tack2ai-seedance-25-td.parameters.priority"}}}` |
| `finalizeDraft.headers.X-TD-Contract` | `"td.video.v1"` |
| `finalizeDraft.headers.Idempotency-Key` | `{"$omitEmpty":{"$ref":"request.extra.idempotencyKey"}}` |
| `finalizeDraft.headers.X-Canvas-Task-ID` | `{"$omitEmpty":{"$ref":"request.extra.idempotencyKey"}}` |
| `poll.method` | `"GET"` |
| `poll.path` | `"/v1/videos/{{taskId}}"` |
| `result.method` | `"GET"` |
| `result.path` | `"/v1/videos/{{taskId}}/content"` |
| `result.headers.Accept` | `"video/mp4, video/quicktime"` |

## Provider 扩展键

- `providerOptions.tack2ai-seedance-25-td.mode`
- `providerOptions.tack2ai-seedance-25-td.parameters`
- `providerOptions.tack2ai-seedance-25-td.parameters.draft`
- `providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after`
- `providerOptions.tack2ai-seedance-25-td.parameters.generate_audio`
- `providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type`
- `providerOptions.tack2ai-seedance-25-td.parameters.output_format`
- `providerOptions.tack2ai-seedance-25-td.parameters.priority`
- `providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame`
- `providerOptions.tack2ai-seedance-25-td.parameters.service_tier`
- `providerOptions.tack2ai-seedance-25-td.parameters.tools`
- `providerOptions.tack2ai-seedance-25-td.parameters.watermark`

动态模型或工作流允许使用文档声明的完整 `parameters/input/extra_body` 对象；该对象是协议本身的开放 schema，不会被宿主裁剪。

## 响应映射逐字段清单

| 映射位置 | 上游路径或转换表达式 |
| --- | --- |
| `response.taskId` | `{"$coalesce":[{"$ref":"response.id"},{"$ref":"response.task_id"},{"$ref":"taskId"}]}` |
| `response.status` | `{"$coalesce":[{"$ref":"response.status"},"pending"]}` |
| `response.videos` | `{"$coalesce":[{"$ref":"response.metadata.url"},{"$ref":"response.video_url"},{"$ref":"response.url"}]}` |
| `response.images` | `{"$if":{"condition":{"$eq":[{"$lower":{"$ref":"response.status"}},"completed"]},"then":{"$ref":"response.metadata.last_frame_url"},"else":null}}` |
| `response.usage` | `{"$ref":"response.usage"}` |
| `response.resultEphemeral` | `true` |
| `response.errorPaths[0]` | `"error"` |
| `response.errorPaths[1]` | `"code"` |
| `response.messagePaths[0]` | `"error.message"` |
| `response.messagePaths[1]` | `"error"` |
| `response.messagePaths[2]` | `"message"` |
| `response.messagePaths[3]` | `"fail_reason"` |

## 响应与错误

插件把上游 task/status/text/media/usage 映射为统一结果。临时媒体 URL 标记为 ephemeral，由宿主立即下载持久化。HTTP 错误、业务 code 和 error object 保持失败语义，不包装成成功。

## 兼容边界

仅适用于 doubao-seedance-2-5-260628。普通生成支持 480p、720p、1080p、4k。画布预设为 4 至 30 秒，TD 协议的编辑请求使用自动时长 -1。扩展字段写入 providerOptions.tack2ai-seedance-25-td.parameters。生成时声音和水印须与画布设置一致。生成样片由宿主设置 videoDraft.create。转成片时只可指定 return_last_frame、output_format、watermark、service_tier、execution_expires_after、priority，不重复发送原提示词、素材、时长、比例、声音、任务类型或工具。服务等级仅支持 default，联网搜索仅在普通生成或样片显式请求 tools=[{"type":"web_search"}] 时启用。实际可选字段以 TD 对该模型开放的参数为准。

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "tack2ai-seedance-25-td",
  "name": "源点动力 TD · Seedance 2.5",
  "version": "2.1.1",
  "author": "源点动力插件作者 / 乐见画布",
  "description": "通过 td.video.v1 生成视频，支持 480p 样片和 1080p、4K 成片。",
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "tack2ai-seedance-25-td",
        "label": "源点动力 TD · Seedance 2.5",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://ai.tack2ai.cn",
        "requiresPublicMediaUrls": true,
        "detachedPolling": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "videoDrafts": {
          "doubao-seedance-2-5-260628": {
            "resolution": "480p",
            "finalResolutions": [
              "1080p",
              "4k"
            ],
            "referenceOnly": true
          }
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "视频模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": false,
            "mapping": "prompt",
            "description": "提示词和参考素材至少提供一项，样片转成片时不传。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "first/last/reference image",
            "description": "显式 role 图片输入。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "required": false,
            "mapping": "reference video",
            "description": "参考视频。"
          },
          {
            "name": "audios",
            "type": "media[]",
            "required": false,
            "mapping": "reference audio/voice",
            "description": "参考音频或音色。"
          },
          {
            "name": "duration",
            "type": "integer",
            "required": false,
            "mapping": "duration/seconds",
            "description": "时长秒数。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "ratio/aspect_ratio/size",
            "description": "画幅比例或尺寸。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "mapping": "resolution",
            "description": "分辨率档位。"
          },
          {
            "name": "generateAudio",
            "type": "boolean",
            "required": false,
            "mapping": "generate_audio",
            "description": "是否生成音频。"
          },
          {
            "name": "watermark",
            "type": "boolean",
            "required": false,
            "mapping": "watermark",
            "description": "水印开关。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "provider-specific fields",
            "description": "插件命名空间内的厂商扩展字段。"
          }
        ],
        "requestBindings": [
          {
            "name": "media",
            "value": {
              "$sortByOrder": {
                "$coalesce": [
                  {
                    "$concatArrays": [
                      {
                        "$map": {
                          "from": {
                            "$ref": "request.images"
                          },
                          "as": "item",
                          "in": {
                            "$merge": [
                              {
                                "$ref": "item"
                              },
                              {
                                "kind": "image"
                              }
                            ]
                          }
                        }
                      },
                      {
                        "$map": {
                          "from": {
                            "$ref": "request.videos"
                          },
                          "as": "item",
                          "in": {
                            "$merge": [
                              {
                                "$ref": "item"
                              },
                              {
                                "kind": "video"
                              }
                            ]
                          }
                        }
                      },
                      {
                        "$map": {
                          "from": {
                            "$ref": "request.audios"
                          },
                          "as": "item",
                          "in": {
                            "$merge": [
                              {
                                "$ref": "item"
                              },
                              {
                                "kind": "audio"
                              }
                            ]
                          }
                        }
                      }
                    ]
                  },
                  {
                    "$ref": "request.inputs"
                  }
                ]
              }
            }
          },
          {
            "name": "mode",
            "value": {
              "$coalesce": [
                {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.mode"
                },
                {
                  "$switch": {
                    "cases": [
                      {
                        "when": {
                          "$gt": [
                            {
                              "$len": {
                                "$filter": {
                                  "from": {
                                    "$ref": "bindings.media"
                                  },
                                  "as": "item",
                                  "where": {
                                    "$eq": [
                                      {
                                        "$ref": "item.role"
                                      },
                                      "last_frame"
                                    ]
                                  }
                                }
                              }
                            },
                            0
                          ]
                        },
                        "then": "first_last_frame"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$len": {
                                "$ref": "bindings.media"
                              }
                            },
                            0
                          ]
                        },
                        "then": "text_to_video"
                      },
                      {
                        "when": {
                          "$or": [
                            {
                              "$eq": [
                                {
                                  "$ref": "request.operation"
                                },
                                "reference_to_video"
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                                    },
                                    {
                                      "$switch": {
                                        "cases": [
                                          {
                                            "when": {
                                              "$eq": [
                                                {
                                                  "$ref": "request.operation"
                                                },
                                                "extend"
                                              ]
                                            },
                                            "then": "extend"
                                          },
                                          {
                                            "when": {
                                              "$in": [
                                                {
                                                  "$ref": "request.operation"
                                                },
                                                [
                                                  "inpaint",
                                                  "replace_element",
                                                  "camera_motion",
                                                  "style_transfer"
                                                ]
                                              ]
                                            },
                                            "then": "edit"
                                          }
                                        ],
                                        "default": null
                                      }
                                    }
                                  ]
                                },
                                "reference"
                              ]
                            }
                          ]
                        },
                        "then": "multi_ref"
                      },
                      {
                        "when": {
                          "$and": [
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$ref": "bindings.media"
                                  }
                                },
                                1
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$filter": {
                                      "from": {
                                        "$ref": "bindings.media"
                                      },
                                      "as": "item",
                                      "where": {
                                        "$eq": [
                                          {
                                            "$ref": "item.kind"
                                          },
                                          "image"
                                        ]
                                      }
                                    }
                                  }
                                },
                                1
                              ]
                            }
                          ]
                        },
                        "then": "image_to_video"
                      }
                    ],
                    "default": "multi_ref"
                  }
                }
              ]
            }
          }
        ],
        "validations": [
          {
            "assert": {
              "$eq": [
                {
                  "$ref": "request.model"
                },
                "doubao-seedance-2-5-260628"
              ]
            },
            "message": "当前协议只接入源点动力 Seedance 2.5"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$eq": [
                      {
                        "$ref": "request.videoDraft.create"
                      },
                      true
                    ]
                  }
                },
                {
                  "$and": [
                    {
                      "$not": {
                        "$gt": [
                          {
                            "$len": {
                              "$ref": "request.videoDraft.taskId"
                            }
                          },
                          0
                        ]
                      }
                    },
                    {
                      "$eq": [
                        {
                          "$if": {
                            "condition": {
                              "$eq": [
                                {
                                  "$lower": {
                                    "$ref": "request.output.resolution"
                                  }
                                },
                                "2160p"
                              ]
                            },
                            "then": "4k",
                            "else": {
                              "$lower": {
                                "$ref": "request.output.resolution"
                              }
                            }
                          }
                        },
                        "480p"
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "生成样片必须使用 480p"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "request.videoDraft.taskId"
                        }
                      },
                      0
                    ]
                  }
                },
                {
                  "$in": [
                    {
                      "$if": {
                        "condition": {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.output.resolution"
                              }
                            },
                            "2160p"
                          ]
                        },
                        "then": "4k",
                        "else": {
                          "$lower": {
                            "$ref": "request.output.resolution"
                          }
                        }
                      }
                    },
                    [
                      "1080p",
                      "4k"
                    ]
                  ]
                }
              ]
            },
            "message": "样片成片必须使用 1080p 或 4K"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters"
                    },
                    null
                  ]
                },
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters"
                    },
                    {
                      "$if": {
                        "condition": {
                          "$gt": [
                            {
                              "$len": {
                                "$ref": "request.videoDraft.taskId"
                              }
                            },
                            0
                          ]
                        },
                        "then": {
                          "return_last_frame": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"
                          },
                          "output_format": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"
                          },
                          "watermark": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"
                          },
                          "service_tier": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"
                          },
                          "execution_expires_after": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                          },
                          "priority": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                          }
                        },
                        "else": {
                          "return_last_frame": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"
                          },
                          "output_format": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"
                          },
                          "watermark": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"
                          },
                          "service_tier": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"
                          },
                          "execution_expires_after": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                          },
                          "priority": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                          },
                          "generate_audio": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.generate_audio"
                          },
                          "omni_reference_task_type": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                          },
                          "tools": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.tools"
                          },
                          "draft": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.draft"
                          }
                        }
                      }
                    }
                  ]
                }
              ]
            },
            "message": "当前阶段包含不支持的 TD 参数"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.draft"
                    },
                    null
                  ]
                },
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.draft"
                    },
                    {
                      "$eq": [
                        {
                          "$ref": "request.videoDraft.create"
                        },
                        true
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "样片参数必须与画布任务一致"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"
                    },
                    null
                  ]
                },
                {
                  "$if": {
                    "condition": {
                      "$gt": [
                        {
                          "$len": {
                            "$ref": "request.videoDraft.taskId"
                          }
                        },
                        0
                      ]
                    },
                    "then": {
                      "$in": [
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"
                        },
                        [
                          true,
                          false
                        ]
                      ]
                    },
                    "else": {
                      "$eq": [
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"
                        },
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.output.watermark"
                            },
                            {
                              "$ref": "request.watermark"
                            }
                          ]
                        }
                      ]
                    }
                  }
                }
              ]
            },
            "message": "水印须为布尔值，生成时须与画布设置一致"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"
                    },
                    null
                  ]
                },
                {
                  "$in": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"
                    },
                    [
                      true,
                      false
                    ]
                  ]
                }
              ]
            },
            "message": "返回尾帧必须为布尔值"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.generate_audio"
                    },
                    null
                  ]
                },
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.generate_audio"
                    },
                    {
                      "$coalesce": [
                        {
                          "$ref": "request.output.generateAudio"
                        },
                        {
                          "$ref": "request.generateAudio"
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "生成声音须与计费时的画布设置一致"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"
                    },
                    null
                  ]
                },
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"
                    },
                    "default"
                  ]
                }
              ]
            },
            "message": "Seedance 2.5 仅支持在线推理"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"
                    },
                    null
                  ]
                },
                {
                  "$in": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"
                    },
                    [
                      "mp4",
                      "mov"
                    ]
                  ]
                }
              ]
            },
            "message": "输出格式必须为 mp4 或 mov"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                    },
                    null
                  ]
                },
                {
                  "$and": [
                    {
                      "$eq": [
                        {
                          "$toInt": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                          }
                        },
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                        }
                      ]
                    },
                    {
                      "$gte": [
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                        },
                        0
                      ]
                    },
                    {
                      "$lte": [
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                        },
                        9
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "优先级须为 0 至 9 的整数"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                    },
                    null
                  ]
                },
                {
                  "$and": [
                    {
                      "$eq": [
                        {
                          "$toInt": {
                            "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                          }
                        },
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                        }
                      ]
                    },
                    {
                      "$gte": [
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                        },
                        3600
                      ]
                    },
                    {
                      "$lte": [
                        {
                          "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                        },
                        259200
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "任务超时须为 3600 至 259200 秒的整数"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.tools"
                    },
                    null
                  ]
                },
                {
                  "$eq": [
                    {
                      "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.tools"
                    },
                    [
                      {
                        "type": "web_search"
                      }
                    ]
                  ]
                }
              ]
            },
            "message": "仅支持 web_search 工具"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$eq": [
                        {
                          "$if": {
                            "condition": {
                              "$eq": [
                                {
                                  "$lower": {
                                    "$ref": "request.output.resolution"
                                  }
                                },
                                "2160p"
                              ]
                            },
                            "then": "4k",
                            "else": {
                              "$lower": {
                                "$ref": "request.output.resolution"
                              }
                            }
                          }
                        },
                        ""
                      ]
                    },
                    {
                      "$in": [
                        {
                          "$if": {
                            "condition": {
                              "$eq": [
                                {
                                  "$lower": {
                                    "$ref": "request.output.resolution"
                                  }
                                },
                                "2160p"
                              ]
                            },
                            "then": "4k",
                            "else": {
                              "$lower": {
                                "$ref": "request.output.resolution"
                              }
                            }
                          }
                        },
                        [
                          "480p",
                          "720p",
                          "1080p",
                          "4k"
                        ]
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "视频分辨率必须为 480p、720p、1080p 或 4K"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.output.duration"
                            },
                            {
                              "$if": {
                                "condition": {
                                  "$eq": [
                                    {
                                      "$trim": {
                                        "$ref": "request.extra.videoSeconds"
                                      }
                                    },
                                    "-1"
                                  ]
                                },
                                "then": -1,
                                "else": null
                              }
                            }
                          ]
                        },
                        null
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.output.duration"
                            },
                            {
                              "$if": {
                                "condition": {
                                  "$eq": [
                                    {
                                      "$trim": {
                                        "$ref": "request.extra.videoSeconds"
                                      }
                                    },
                                    "-1"
                                  ]
                                },
                                "then": -1,
                                "else": null
                              }
                            }
                          ]
                        },
                        -1
                      ]
                    },
                    {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$toInt": {
                                "$coalesce": [
                                  {
                                    "$ref": "request.output.duration"
                                  },
                                  {
                                    "$if": {
                                      "condition": {
                                        "$eq": [
                                          {
                                            "$trim": {
                                              "$ref": "request.extra.videoSeconds"
                                            }
                                          },
                                          "-1"
                                        ]
                                      },
                                      "then": -1,
                                      "else": null
                                    }
                                  }
                                ]
                              }
                            },
                            {
                              "$coalesce": [
                                {
                                  "$ref": "request.output.duration"
                                },
                                {
                                  "$if": {
                                    "condition": {
                                      "$eq": [
                                        {
                                          "$trim": {
                                            "$ref": "request.extra.videoSeconds"
                                          }
                                        },
                                        "-1"
                                      ]
                                    },
                                    "then": -1,
                                    "else": null
                                  }
                                }
                              ]
                            }
                          ]
                        },
                        {
                          "$gte": [
                            {
                              "$coalesce": [
                                {
                                  "$ref": "request.output.duration"
                                },
                                {
                                  "$if": {
                                    "condition": {
                                      "$eq": [
                                        {
                                          "$trim": {
                                            "$ref": "request.extra.videoSeconds"
                                          }
                                        },
                                        "-1"
                                      ]
                                    },
                                    "then": -1,
                                    "else": null
                                  }
                                }
                              ]
                            },
                            4
                          ]
                        },
                        {
                          "$lte": [
                            {
                              "$coalesce": [
                                {
                                  "$ref": "request.output.duration"
                                },
                                {
                                  "$if": {
                                    "condition": {
                                      "$eq": [
                                        {
                                          "$trim": {
                                            "$ref": "request.extra.videoSeconds"
                                          }
                                        },
                                        "-1"
                                      ]
                                    },
                                    "then": -1,
                                    "else": null
                                  }
                                }
                              ]
                            },
                            30
                          ]
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "视频时长须为 4 至 30 秒或 -1"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$gt": [
                        {
                          "$len": {
                            "$trim": {
                              "$ref": "request.prompt"
                            }
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$gt": [
                        {
                          "$len": {
                            "$ref": "bindings.media"
                          }
                        },
                        0
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "请填写提示词或提供参考素材"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$filter": {
                          "from": {
                            "$ref": "bindings.media"
                          },
                          "as": "item",
                          "where": {
                            "$not": {
                              "$switch": {
                                "cases": [
                                  {
                                    "when": {
                                      "$eq": [
                                        {
                                          "$ref": "item.kind"
                                        },
                                        "image"
                                      ]
                                    },
                                    "then": {
                                      "$in": [
                                        {
                                          "$ref": "item.role"
                                        },
                                        [
                                          "",
                                          "reference_image",
                                          "subject_reference",
                                          "style_reference",
                                          "edit_source",
                                          "first_frame",
                                          "last_frame"
                                        ]
                                      ]
                                    }
                                  },
                                  {
                                    "when": {
                                      "$eq": [
                                        {
                                          "$ref": "item.kind"
                                        },
                                        "video"
                                      ]
                                    },
                                    "then": {
                                      "$in": [
                                        {
                                          "$ref": "item.role"
                                        },
                                        [
                                          "",
                                          "reference_video",
                                          "edit_source"
                                        ]
                                      ]
                                    }
                                  },
                                  {
                                    "when": {
                                      "$eq": [
                                        {
                                          "$ref": "item.kind"
                                        },
                                        "audio"
                                      ]
                                    },
                                    "then": {
                                      "$in": [
                                        {
                                          "$ref": "item.role"
                                        },
                                        [
                                          "",
                                          "reference_audio",
                                          "reference_voice"
                                        ]
                                      ]
                                    }
                                  }
                                ],
                                "default": false
                              }
                            }
                          }
                        }
                      }
                    },
                    0
                  ]
                }
              ]
            },
            "message": "不支持的参考素材类型或角色"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$filter": {
                          "from": {
                            "$ref": "bindings.media"
                          },
                          "as": "item",
                          "where": {
                            "$eq": [
                              {
                                "$len": {
                                  "$trim": {
                                    "$ref": "item.value"
                                  }
                                }
                              },
                              0
                            ]
                          }
                        }
                      }
                    },
                    0
                  ]
                }
              ]
            },
            "message": "视频参考素材缺少可访问地址"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$switch": {
                    "cases": [
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "bindings.mode"
                            },
                            "text_to_video"
                          ]
                        },
                        "then": {
                          "$eq": [
                            {
                              "$len": {
                                "$ref": "bindings.media"
                              }
                            },
                            0
                          ]
                        }
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "bindings.mode"
                            },
                            "image_to_video"
                          ]
                        },
                        "then": {
                          "$and": [
                            {
                              "$and": [
                                {
                                  "$eq": [
                                    {
                                      "$len": {
                                        "$ref": "bindings.media"
                                      }
                                    },
                                    1
                                  ]
                                },
                                {
                                  "$eq": [
                                    {
                                      "$len": {
                                        "$filter": {
                                          "from": {
                                            "$ref": "bindings.media"
                                          },
                                          "as": "item",
                                          "where": {
                                            "$eq": [
                                              {
                                                "$ref": "item.kind"
                                              },
                                              "image"
                                            ]
                                          }
                                        }
                                      }
                                    },
                                    1
                                  ]
                                }
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$filter": {
                                      "from": {
                                        "$ref": "bindings.media"
                                      },
                                      "as": "item",
                                      "where": {
                                        "$eq": [
                                          {
                                            "$ref": "item.role"
                                          },
                                          "last_frame"
                                        ]
                                      }
                                    }
                                  }
                                },
                                0
                              ]
                            }
                          ]
                        }
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "bindings.mode"
                            },
                            "first_last_frame"
                          ]
                        },
                        "then": {
                          "$and": [
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$ref": "bindings.media"
                                  }
                                },
                                2
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$filter": {
                                      "from": {
                                        "$ref": "bindings.media"
                                      },
                                      "as": "item",
                                      "where": {
                                        "$eq": [
                                          {
                                            "$ref": "item.role"
                                          },
                                          "first_frame"
                                        ]
                                      }
                                    }
                                  }
                                },
                                1
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$filter": {
                                      "from": {
                                        "$ref": "bindings.media"
                                      },
                                      "as": "item",
                                      "where": {
                                        "$eq": [
                                          {
                                            "$ref": "item.role"
                                          },
                                          "last_frame"
                                        ]
                                      }
                                    }
                                  }
                                },
                                1
                              ]
                            }
                          ]
                        }
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "bindings.mode"
                            },
                            "multi_ref"
                          ]
                        },
                        "then": {
                          "$and": [
                            {
                              "$gt": [
                                {
                                  "$len": {
                                    "$ref": "bindings.media"
                                  }
                                },
                                0
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$filter": {
                                      "from": {
                                        "$ref": "bindings.media"
                                      },
                                      "as": "item",
                                      "where": {
                                        "$eq": [
                                          {
                                            "$ref": "item.role"
                                          },
                                          "first_frame"
                                        ]
                                      }
                                    }
                                  }
                                },
                                0
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$len": {
                                    "$filter": {
                                      "from": {
                                        "$ref": "bindings.media"
                                      },
                                      "as": "item",
                                      "where": {
                                        "$eq": [
                                          {
                                            "$ref": "item.role"
                                          },
                                          "last_frame"
                                        ]
                                      }
                                    }
                                  }
                                },
                                0
                              ]
                            }
                          ]
                        }
                      }
                    ],
                    "default": false
                  }
                }
              ]
            },
            "message": "参考素材与视频模式不匹配，首尾帧须各一张且不能混用普通参考素材"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$eq": [
                        {
                          "$switch": {
                            "cases": [
                              {
                                "when": {
                                  "$eq": [
                                    {
                                      "$ref": "request.operation"
                                    },
                                    "extend"
                                  ]
                                },
                                "then": "extend"
                              },
                              {
                                "when": {
                                  "$in": [
                                    {
                                      "$ref": "request.operation"
                                    },
                                    [
                                      "inpaint",
                                      "replace_element",
                                      "camera_motion",
                                      "style_transfer"
                                    ]
                                  ]
                                },
                                "then": "edit"
                              }
                            ],
                            "default": null
                          }
                        },
                        null
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                            },
                            {
                              "$switch": {
                                "cases": [
                                  {
                                    "when": {
                                      "$eq": [
                                        {
                                          "$ref": "request.operation"
                                        },
                                        "extend"
                                      ]
                                    },
                                    "then": "extend"
                                  },
                                  {
                                    "when": {
                                      "$in": [
                                        {
                                          "$ref": "request.operation"
                                        },
                                        [
                                          "inpaint",
                                          "replace_element",
                                          "camera_motion",
                                          "style_transfer"
                                        ]
                                      ]
                                    },
                                    "then": "edit"
                                  }
                                ],
                                "default": null
                              }
                            }
                          ]
                        },
                        {
                          "$switch": {
                            "cases": [
                              {
                                "when": {
                                  "$eq": [
                                    {
                                      "$ref": "request.operation"
                                    },
                                    "extend"
                                  ]
                                },
                                "then": "extend"
                              },
                              {
                                "when": {
                                  "$in": [
                                    {
                                      "$ref": "request.operation"
                                    },
                                    [
                                      "inpaint",
                                      "replace_element",
                                      "camera_motion",
                                      "style_transfer"
                                    ]
                                  ]
                                },
                                "then": "edit"
                              }
                            ],
                            "default": null
                          }
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "参考任务类型与画布编辑操作不一致"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                            },
                            {
                              "$switch": {
                                "cases": [
                                  {
                                    "when": {
                                      "$eq": [
                                        {
                                          "$ref": "request.operation"
                                        },
                                        "extend"
                                      ]
                                    },
                                    "then": "extend"
                                  },
                                  {
                                    "when": {
                                      "$in": [
                                        {
                                          "$ref": "request.operation"
                                        },
                                        [
                                          "inpaint",
                                          "replace_element",
                                          "camera_motion",
                                          "style_transfer"
                                        ]
                                      ]
                                    },
                                    "then": "edit"
                                  }
                                ],
                                "default": null
                              }
                            }
                          ]
                        },
                        null
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                            },
                            {
                              "$switch": {
                                "cases": [
                                  {
                                    "when": {
                                      "$eq": [
                                        {
                                          "$ref": "request.operation"
                                        },
                                        "extend"
                                      ]
                                    },
                                    "then": "extend"
                                  },
                                  {
                                    "when": {
                                      "$in": [
                                        {
                                          "$ref": "request.operation"
                                        },
                                        [
                                          "inpaint",
                                          "replace_element",
                                          "camera_motion",
                                          "style_transfer"
                                        ]
                                      ]
                                    },
                                    "then": "edit"
                                  }
                                ],
                                "default": null
                              }
                            }
                          ]
                        },
                        "auto"
                      ]
                    },
                    {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$ref": "bindings.mode"
                            },
                            "multi_ref"
                          ]
                        },
                        {
                          "$in": [
                            {
                              "$coalesce": [
                                {
                                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                                },
                                {
                                  "$switch": {
                                    "cases": [
                                      {
                                        "when": {
                                          "$eq": [
                                            {
                                              "$ref": "request.operation"
                                            },
                                            "extend"
                                          ]
                                        },
                                        "then": "extend"
                                      },
                                      {
                                        "when": {
                                          "$in": [
                                            {
                                              "$ref": "request.operation"
                                            },
                                            [
                                              "inpaint",
                                              "replace_element",
                                              "camera_motion",
                                              "style_transfer"
                                            ]
                                          ]
                                        },
                                        "then": "edit"
                                      }
                                    ],
                                    "default": null
                                  }
                                }
                              ]
                            },
                            [
                              "reference",
                              "edit",
                              "extend"
                            ]
                          ]
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "当前模式不支持该全能参考任务类型"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$not": {
                        "$in": [
                          {
                            "$coalesce": [
                              {
                                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                              },
                              {
                                "$switch": {
                                  "cases": [
                                    {
                                      "when": {
                                        "$eq": [
                                          {
                                            "$ref": "request.operation"
                                          },
                                          "extend"
                                        ]
                                      },
                                      "then": "extend"
                                    },
                                    {
                                      "when": {
                                        "$in": [
                                          {
                                            "$ref": "request.operation"
                                          },
                                          [
                                            "inpaint",
                                            "replace_element",
                                            "camera_motion",
                                            "style_transfer"
                                          ]
                                        ]
                                      },
                                      "then": "edit"
                                    }
                                  ],
                                  "default": null
                                }
                              }
                            ]
                          },
                          [
                            "edit",
                            "extend"
                          ]
                        ]
                      }
                    },
                    {
                      "$gt": [
                        {
                          "$len": {
                            "$filter": {
                              "from": {
                                "$ref": "bindings.media"
                              },
                              "as": "item",
                              "where": {
                                "$eq": [
                                  {
                                    "$ref": "item.kind"
                                  },
                                  "video"
                                ]
                              }
                            }
                          }
                        },
                        0
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "视频编辑和延长需要参考视频"
          },
          {
            "assert": {
              "$or": [
                {
                  "$gt": [
                    {
                      "$len": {
                        "$ref": "request.videoDraft.taskId"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$not": {
                        "$eq": [
                          {
                            "$coalesce": [
                              {
                                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                              },
                              {
                                "$switch": {
                                  "cases": [
                                    {
                                      "when": {
                                        "$eq": [
                                          {
                                            "$ref": "request.operation"
                                          },
                                          "extend"
                                        ]
                                      },
                                      "then": "extend"
                                    },
                                    {
                                      "when": {
                                        "$in": [
                                          {
                                            "$ref": "request.operation"
                                          },
                                          [
                                            "inpaint",
                                            "replace_element",
                                            "camera_motion",
                                            "style_transfer"
                                          ]
                                        ]
                                      },
                                      "then": "edit"
                                    }
                                  ],
                                  "default": null
                                }
                              }
                            ]
                          },
                          "edit"
                        ]
                      }
                    },
                    {
                      "$eq": [
                        {
                          "$coalesce": [
                            {
                              "$ref": "request.output.duration"
                            },
                            {
                              "$if": {
                                "condition": {
                                  "$eq": [
                                    {
                                      "$trim": {
                                        "$ref": "request.extra.videoSeconds"
                                      }
                                    },
                                    "-1"
                                  ]
                                },
                                "then": -1,
                                "else": null
                              }
                            }
                          ]
                        },
                        -1
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "视频编辑须使用自动时长"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/v1/videos",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "mode": {
              "$ref": "bindings.mode"
            },
            "prompt": {
              "$omitEmpty": {
                "$ref": "request.prompt"
              }
            },
            "input": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "bindings.media"
                        }
                      },
                      0
                    ]
                  },
                  "then": {
                    "media": {
                      "$map": {
                        "from": {
                          "$ref": "bindings.media"
                        },
                        "as": "item",
                        "in": {
                          "type": {
                            "$switch": {
                              "cases": [
                                {
                                  "when": {
                                    "$eq": [
                                      {
                                        "$ref": "bindings.mode"
                                      },
                                      "first_last_frame"
                                    ]
                                  },
                                  "then": {
                                    "$ref": "item.role"
                                  }
                                },
                                {
                                  "when": {
                                    "$eq": [
                                      {
                                        "$ref": "item.kind"
                                      },
                                      "video"
                                    ]
                                  },
                                  "then": "reference_video"
                                },
                                {
                                  "when": {
                                    "$eq": [
                                      {
                                        "$ref": "item.kind"
                                      },
                                      "audio"
                                    ]
                                  },
                                  "then": "reference_audio"
                                }
                              ],
                              "default": "reference_image"
                            }
                          },
                          "url": {
                            "$ref": "item.value"
                          }
                        }
                      }
                    }
                  },
                  "else": null
                }
              }
            },
            "duration": {
              "$omitEmpty": {
                "$coalesce": [
                  {
                    "$ref": "request.output.duration"
                  },
                  {
                    "$if": {
                      "condition": {
                        "$eq": [
                          {
                            "$trim": {
                              "$ref": "request.extra.videoSeconds"
                            }
                          },
                          "-1"
                        ]
                      },
                      "then": -1,
                      "else": null
                    }
                  }
                ]
              }
            },
            "resolution": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$eq": [
                      {
                        "$lower": {
                          "$ref": "request.output.resolution"
                        }
                      },
                      "2160p"
                    ]
                  },
                  "then": "4k",
                  "else": {
                    "$lower": {
                      "$ref": "request.output.resolution"
                    }
                  }
                }
              }
            },
            "ratio": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$or": [
                      {
                        "$in": [
                          {
                            "$ref": "bindings.mode"
                          },
                          [
                            "image_to_video",
                            "first_last_frame"
                          ]
                        ]
                      },
                      {
                        "$in": [
                          {
                            "$coalesce": [
                              {
                                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                              },
                              {
                                "$switch": {
                                  "cases": [
                                    {
                                      "when": {
                                        "$eq": [
                                          {
                                            "$ref": "request.operation"
                                          },
                                          "extend"
                                        ]
                                      },
                                      "then": "extend"
                                    },
                                    {
                                      "when": {
                                        "$in": [
                                          {
                                            "$ref": "request.operation"
                                          },
                                          [
                                            "inpaint",
                                            "replace_element",
                                            "camera_motion",
                                            "style_transfer"
                                          ]
                                        ]
                                      },
                                      "then": "edit"
                                    }
                                  ],
                                  "default": null
                                }
                              }
                            ]
                          },
                          [
                            "edit",
                            "extend"
                          ]
                        ]
                      }
                    ]
                  },
                  "then": "adaptive",
                  "else": {
                    "$ref": "request.output.aspectRatio"
                  }
                }
              }
            },
            "parameters": {
              "return_last_frame": {
                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"
              },
              "output_format": {
                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"
              },
              "watermark": {
                "$coalesce": [
                  {
                    "$ref": "request.output.watermark"
                  },
                  {
                    "$ref": "request.watermark"
                  }
                ]
              },
              "service_tier": {
                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"
              },
              "execution_expires_after": {
                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
              },
              "priority": {
                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
              },
              "generate_audio": {
                "$coalesce": [
                  {
                    "$ref": "request.output.generateAudio"
                  },
                  {
                    "$ref": "request.generateAudio"
                  }
                ]
              },
              "omni_reference_task_type": {
                "$coalesce": [
                  {
                    "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.omni_reference_task_type"
                  },
                  {
                    "$switch": {
                      "cases": [
                        {
                          "when": {
                            "$eq": [
                              {
                                "$ref": "request.operation"
                              },
                              "extend"
                            ]
                          },
                          "then": "extend"
                        },
                        {
                          "when": {
                            "$in": [
                              {
                                "$ref": "request.operation"
                              },
                              [
                                "inpaint",
                                "replace_element",
                                "camera_motion",
                                "style_transfer"
                              ]
                            ]
                          },
                          "then": "edit"
                        }
                      ],
                      "default": null
                    }
                  }
                ]
              },
              "tools": {
                "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.tools"
              },
              "draft": {
                "$if": {
                  "condition": {
                    "$eq": [
                      {
                        "$ref": "request.videoDraft.create"
                      },
                      true
                    ]
                  },
                  "then": true,
                  "else": {
                    "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.draft"
                  }
                }
              }
            }
          },
          "headers": {
            "X-TD-Contract": "td.video.v1",
            "Idempotency-Key": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            },
            "X-Canvas-Task-ID": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            }
          }
        },
        "finalizeDraft": {
          "method": "POST",
          "path": "/v1/videos",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "draft_task_id": {
              "$ref": "request.videoDraft.taskId"
            },
            "resolution": {
              "$if": {
                "condition": {
                  "$eq": [
                    {
                      "$lower": {
                        "$ref": "request.output.resolution"
                      }
                    },
                    "2160p"
                  ]
                },
                "then": "4k",
                "else": {
                  "$lower": {
                    "$ref": "request.output.resolution"
                  }
                }
              }
            },
            "parameters": {
              "$omitEmpty": {
                "return_last_frame": {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.return_last_frame"
                },
                "output_format": {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.output_format"
                },
                "watermark": {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.watermark"
                },
                "service_tier": {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.service_tier"
                },
                "execution_expires_after": {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.execution_expires_after"
                },
                "priority": {
                  "$ref": "request.providerOptions.tack2ai-seedance-25-td.parameters.priority"
                }
              }
            }
          },
          "headers": {
            "X-TD-Contract": "td.video.v1",
            "Idempotency-Key": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            },
            "X-Canvas-Task-ID": {
              "$omitEmpty": {
                "$ref": "request.extra.idempotencyKey"
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v1/videos/{{taskId}}"
        },
        "result": {
          "method": "GET",
          "path": "/v1/videos/{{taskId}}/content",
          "headers": {
            "Accept": "video/mp4, video/quicktime"
          }
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.id"
              },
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
          "videos": {
            "$coalesce": [
              {
                "$ref": "response.metadata.url"
              },
              {
                "$ref": "response.video_url"
              },
              {
                "$ref": "response.url"
              }
            ]
          },
          "images": {
            "$if": {
              "condition": {
                "$eq": [
                  {
                    "$lower": {
                      "$ref": "response.status"
                    }
                  },
                  "completed"
                ]
              },
              "then": {
                "$ref": "response.metadata.last_frame_url"
              },
              "else": null
            }
          },
          "usage": {
            "$ref": "response.usage"
          },
          "resultEphemeral": true,
          "errorPaths": [
            "error",
            "code"
          ],
          "messagePaths": [
            "error.message",
            "error",
            "message",
            "fail_reason"
          ]
        }
      }
    ]
  }
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
