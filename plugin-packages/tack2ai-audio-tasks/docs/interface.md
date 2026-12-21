# 源点动力 TD 异步音频 接口字段

## 协议身份

- 插件 ID：`tack2ai-audio-tasks`。
- Provider ID：`tack2ai-audio-tasks`。
- 能力：`audio`。
- 默认 Base URL：`https://ai.tack2ai.cn`。
- 鉴权驱动：`bearer`。
- 创建：`POST /v1/audio/tasks`。
- 查询：`GET /v1/tasks/{{taskId}}`。
- 取消：`POST /v1/tasks/{{taskId}}/cancel`。

## 配置字段

| 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `apiKey` | secret | 是 | API Key |

## 统一字段映射

| 统一字段 | 类型 | 必填 | 上游映射 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | `model` | 渠道目录返回的完整上游型号。 |
| `prompt` | string | 是 | `prompt` | 音频生成提示词。 |
| `audioFormat` | string | 否 | `format` | 按模型目录选择输出格式。 |
| `audioSpeed` | number | 否 | `speech_rate` | 宿主将语速倍数换算为相对正常语速的整数百分比。 |
| `images` | array | 否 | `images` | 按目录限制传入参考图片地址。 |
| `audios` | array | 否 | `audios` | 按目录限制传入参考音频地址。 |

## 上游请求模板逐字段清单

下表由插件请求模板生成，覆盖 body、query、headers 和 multipart 文件声明中的每个字段。

| 上游位置 | 值或转换表达式 |
| --- | --- |
| `create.method` | `"POST"` |
| `create.path` | `"/v1/audio/tasks"` |
| `create.contentType` | `"application/json"` |
| `create.body.model` | `{"$ref":"request.model"}` |
| `create.body.mode` | `"audio_generation"` |
| `create.body.prompt` | `{"$ref":"request.prompt"}` |
| `create.body.format` | `{"$omitEmpty":{"$ref":"request.extra.audioFormat"}}` |
| `create.body.speech_rate` | `{"$omitEmpty":{"$if":{"condition":{"$gt":[{"$toFloat":{"$ref":"request.extra.audioSpeed"}},0]},"then":{"$add":[{"$toInt":{"$add":[{"$multiply":[{"$toFloat":{"$ref":"request.extra.audioSpeed"}},100]},0.5]}},-100]},"else":null}}}` |
| `create.body.images` | `{"$omitEmpty":{"$map":{"from":{"$sortByOrder":{"$ref":"request.images"}},"as":"media","in":{"$ref":"media.url"}}}}` |
| `create.body.audios` | `{"$omitEmpty":{"$map":{"from":{"$sortByOrder":{"$ref":"request.audios"}},"as":"media","in":{"$ref":"media.url"}}}}` |
| `create.headers.X-TD-Contract` | `"td.audio.v1"` |
| `create.headers.Idempotency-Key` | `{"$ref":"request.extra.idempotencyKey"}` |
| `poll.method` | `"GET"` |
| `poll.path` | `"/v1/tasks/{{taskId}}"` |
| `cancel.method` | `"POST"` |
| `cancel.path` | `"/v1/tasks/{{taskId}}/cancel"` |
| `result.method` | `"GET"` |
| `result.path` | `"/v1/tasks/{{taskId}}/artifacts"` |

## Provider 扩展键

- 无额外扩展键。

动态模型或工作流允许使用文档声明的完整 `parameters/input/extra_body` 对象；该对象是协议本身的开放 schema，不会被宿主裁剪。

## 响应映射逐字段清单

| 映射位置 | 上游路径或转换表达式 |
| --- | --- |
| `response.taskId` | `{"$coalesce":[{"$ref":"response.task_id"},{"$ref":"response.id"}]}` |
| `response.status` | `{"$switch":{"cases":[{"when":{"$in":[{"$lower":{"$trim":{"$ref":"response.delivery_status"}}},["failed","expired"]]},"then":"failed"},{"when":{"$and":[{"$in":[{"$lower":{"$trim":{"$ref":"response.status"}}},["","succeeded","success","completed","complete","done","task_status_succeed"]]},{"$not":{"$in":[{"$lower":{"$trim":{"$ref":"response.delivery_status"}}},["","ready"]]}}]},"then":"processing"}],"default":{"$lower":{"$trim":{"$ref":"response.status"}}}}}` |
| `response.message` | `{"$coalesce":[{"$ref":"response.error.message"},{"$ref":"response.fail_reason"}]}` |
| `response.errorPaths[0]` | `"error.code"` |
| `response.resultKind` | `"audio"` |
| `response.resultEphemeral` | `true` |
| `response.audios` | `{"$if":{"condition":{"$and":[{"$in":[{"$lower":{"$trim":{"$ref":"response.status"}}},["","succeeded","success","completed","complete","done","task_status_succeed"]]},{"$in":[{"$lower":{"$trim":{"$ref":"response.delivery_status"}}},["","ready"]]}]},"then":{"$map":{"from":{"$filter":{"from":{"$ref":"response.artifacts"},"as":"item","where":{"$ne":[{"$ref":"item.expired"},true]}}},"as":"item","in":{"$ref":"item.content_url"}}},"else":null}}` |

## 响应与错误

插件把上游 task/status/text/media/usage 映射为统一结果。临时媒体 URL 标记为 ephemeral，由宿主立即下载持久化。HTTP 错误、业务 code 和 error object 保持失败语义，不包装成成功。

## 兼容边界

保存任务 ID 后查询原任务。交付失败时终止，交付中忽略预览。完成后读取产物清单，按 content_url 下载未过期音频。参考图片和音频需要网关可访问的公网 HTTPS 地址。

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "tack2ai-audio-tasks",
  "name": "源点动力 TD 异步音频",
  "version": "1.0.1",
  "author": "源点动力 / 乐见画布",
  "description": "源点动力 TD 异步音频 独立请求协议插件。",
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
        "id": "tack2ai-audio-tasks",
        "label": "源点动力 TD 异步音频",
        "capabilities": [
          "audio"
        ],
        "scopes": [
          "admin.system-channel",
          "canvas"
        ],
        "baseUrl": "https://ai.tack2ai.cn",
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "渠道目录返回的完整上游型号。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "prompt",
            "description": "音频生成提示词。"
          },
          {
            "name": "audioFormat",
            "type": "string",
            "required": false,
            "mapping": "format",
            "description": "按模型目录选择输出格式。"
          },
          {
            "name": "audioSpeed",
            "type": "number",
            "required": false,
            "mapping": "speech_rate",
            "description": "宿主将语速倍数换算为相对正常语速的整数百分比。"
          },
          {
            "name": "images",
            "type": "array",
            "required": false,
            "mapping": "images",
            "description": "按目录限制传入参考图片地址。"
          },
          {
            "name": "audios",
            "type": "array",
            "required": false,
            "mapping": "audios",
            "description": "按目录限制传入参考音频地址。"
          }
        ],
        "validations": [
          {
            "assert": {
              "$eq": [
                {
                  "$len": {
                    "$filter": {
                      "from": {
                        "$concatArrays": [
                          {
                            "$ref": "request.images"
                          },
                          {
                            "$ref": "request.audios"
                          }
                        ]
                      },
                      "as": "media",
                      "where": {
                        "$not": {
                          "$publicHttpsUrl": {
                            "$ref": "media.url"
                          }
                        }
                      }
                    }
                  }
                },
                0
              ]
            },
            "message": "源点动力异步音频的参考素材需要公网可访问的 HTTPS 地址"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/v1/audio/tasks",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "mode": "audio_generation",
            "prompt": {
              "$ref": "request.prompt"
            },
            "format": {
              "$omitEmpty": {
                "$ref": "request.extra.audioFormat"
              }
            },
            "speech_rate": {
              "$omitEmpty": {
                "$if": {
                  "condition": {
                    "$gt": [
                      {
                        "$toFloat": {
                          "$ref": "request.extra.audioSpeed"
                        }
                      },
                      0
                    ]
                  },
                  "then": {
                    "$add": [
                      {
                        "$toInt": {
                          "$add": [
                            {
                              "$multiply": [
                                {
                                  "$toFloat": {
                                    "$ref": "request.extra.audioSpeed"
                                  }
                                },
                                100
                              ]
                            },
                            0.5
                          ]
                        }
                      },
                      -100
                    ]
                  },
                  "else": null
                }
              }
            },
            "images": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.images"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.url"
                  }
                }
              }
            },
            "audios": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.audios"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.url"
                  }
                }
              }
            }
          },
          "headers": {
            "X-TD-Contract": "td.audio.v1",
            "Idempotency-Key": {
              "$ref": "request.extra.idempotencyKey"
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/v1/tasks/{{taskId}}"
        },
        "cancel": {
          "method": "POST",
          "path": "/v1/tasks/{{taskId}}/cancel"
        },
        "result": {
          "method": "GET",
          "path": "/v1/tasks/{{taskId}}/artifacts"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "response.id"
              }
            ]
          },
          "status": {
            "$switch": {
              "cases": [
                {
                  "when": {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$ref": "response.delivery_status"
                          }
                        }
                      },
                      [
                        "failed",
                        "expired"
                      ]
                    ]
                  },
                  "then": "failed"
                },
                {
                  "when": {
                    "$and": [
                      {
                        "$in": [
                          {
                            "$lower": {
                              "$trim": {
                                "$ref": "response.status"
                              }
                            }
                          },
                          [
                            "",
                            "succeeded",
                            "success",
                            "completed",
                            "complete",
                            "done",
                            "task_status_succeed"
                          ]
                        ]
                      },
                      {
                        "$not": {
                          "$in": [
                            {
                              "$lower": {
                                "$trim": {
                                  "$ref": "response.delivery_status"
                                }
                              }
                            },
                            [
                              "",
                              "ready"
                            ]
                          ]
                        }
                      }
                    ]
                  },
                  "then": "processing"
                }
              ],
              "default": {
                "$lower": {
                  "$trim": {
                    "$ref": "response.status"
                  }
                }
              }
            }
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.fail_reason"
              }
            ]
          },
          "errorPaths": [
            "error.code"
          ],
          "resultKind": "audio",
          "resultEphemeral": true,
          "audios": {
            "$if": {
              "condition": {
                "$and": [
                  {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$ref": "response.status"
                          }
                        }
                      },
                      [
                        "",
                        "succeeded",
                        "success",
                        "completed",
                        "complete",
                        "done",
                        "task_status_succeed"
                      ]
                    ]
                  },
                  {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$ref": "response.delivery_status"
                          }
                        }
                      },
                      [
                        "",
                        "ready"
                      ]
                    ]
                  }
                ]
              },
              "then": {
                "$map": {
                  "from": {
                    "$filter": {
                      "from": {
                        "$ref": "response.artifacts"
                      },
                      "as": "item",
                      "where": {
                        "$ne": [
                          {
                            "$ref": "item.expired"
                          },
                          true
                        ]
                      }
                    }
                  },
                  "as": "item",
                  "in": {
                    "$ref": "item.content_url"
                  }
                }
              },
              "else": null
            }
          }
        }
      }
    ]
  }
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
