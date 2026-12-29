package app

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// 仅替换媒体值。键、结构、普通文本和错误仍由原协议解析，受 JSON 预算约束。
// audio 非空时只读取一个完整对象，允许连续 JSON 及 SSE data 行。
func (m *providerMediaFiles) readMediaJSON(reader *bufio.Reader, audio io.Writer) ([]byte, error) {
	return scanMediaJSON(reader, audio, maxProviderResponseBytes, 32<<10, m.stage)
}

func scanMediaJSON(reader *bufio.Reader, audio io.Writer, limit int64, threshold int, stage func(func(io.Writer) error) ([]byte, error)) ([]byte, error) {
	var out bytes.Buffer
	var key string
	var last byte
	depth := 0
	for {
		if int64(out.Len()) > limit {
			return nil, fmt.Errorf("上游响应元数据超过 %s 限制：%w", formatStorageLimit(limit), &http.MaxBytesError{Limit: limit})
		}
		ch, err := reader.ReadByte()
		if err == io.EOF {
			return out.Bytes(), nil
		}
		if err != nil {
			return nil, err
		}
		out.WriteByte(ch)
		switch ch {
		case ' ', '\t', '\r', '\n':
			continue
		case '{':
			depth++
		case '}':
			depth--
			if audio != nil && depth == 0 {
				return out.Bytes(), nil
			}
		case '"':
			if last == ':' || last == '[' || last == ',' {
				field := key
				if last != ':' {
					field = ""
				}
				prefix, stream := inlineMediaPrefix(reader, field, audio != nil, threshold)
				if stream {
					_, _ = reader.Discard(len(prefix))
					src := &quotedBase64Reader{reader: reader}
					decode := func(dst io.Writer) error {
						_, err := io.Copy(dst, base64.NewDecoder(base64.StdEncoding, src))
						if err == nil && !src.closed {
							return io.ErrUnexpectedEOF
						}
						return err
					}
					if audio != nil {
						if err := decode(audio); err != nil {
							return nil, err
						}
					} else {
						token, err := stage(decode)
						if err != nil {
							return nil, err
						}
						out.WriteString(prefix)
						out.WriteString(base64.StdEncoding.EncodeToString(token))
					}
					out.WriteByte('"')
					last = '"'
					continue
				}
			}
			start := out.Len()
			escaped := false
			for {
				c, err := reader.ReadByte()
				if err != nil {
					return nil, err
				}
				out.WriteByte(c)
				if int64(out.Len()) > limit {
					return nil, fmt.Errorf("上游响应元数据超过 %s 限制：%w", formatStorageLimit(limit), &http.MaxBytesError{Limit: limit})
				}
				if c == '"' && !escaped {
					break
				}
				escaped = c == '\\' && !escaped
			}
			key = ""
			if out.Len()-start < 128 {
				key = strings.ToLower(string(out.Bytes()[start : out.Len()-1]))
			}
		}
		last = ch
	}
}

func inlineMediaPrefix(reader *bufio.Reader, field string, audio bool, threshold int) (string, bool) {
	switch field {
	case "data", "audio":
	case "b64_json", "base64", "image_base64", "audio_base64", "video_base64", "b64", "bytesbase64encoded", "image", "video":
		if audio {
			return "", false
		}
	default:
		if audio {
			return "", false
		}
		head, _ := reader.Peek(5)
		if string(head) != "data:" {
			return "", false
		}
	}
	head, _ := reader.Peek(threshold)
	if len(head) < threshold || bytes.IndexByte(head, '"') >= 0 {
		return "", false
	}
	if bytes.HasPrefix(head, []byte("data:")) {
		index := bytes.Index(head[:256], []byte(";base64,"))
		if index < 0 {
			return "", false
		}
		return string(head[:index+len(";base64,")]), true
	}
	if bytes.ContainsAny(head[:64], ":, ") {
		return "", false
	}
	return "", true
}

// 只消费当前字符串，处理 JSON 转义，补齐未带填充的尾组。解码器读取不到下一字段。
type quotedBase64Reader struct {
	reader *bufio.Reader
	closed bool
	count  int64
	pad    int
}

func (s *quotedBase64Reader) Read(p []byte) (int, error) {
	n := 0
	for n < len(p) && !s.closed {
		c, err := s.reader.ReadByte()
		if err != nil {
			if err == io.EOF {
				err = io.ErrUnexpectedEOF
			}
			return n, err
		}
		if c == '"' {
			s.closed = true
			s.pad = int((4 - s.count%4) % 4)
			break
		}
		if c < 0x20 {
			return n, errors.New("媒体 Base64 含未转义控制字符")
		}
		if c == '\\' {
			c, err = s.reader.ReadByte()
			if err != nil {
				return n, io.ErrUnexpectedEOF
			}
			switch c {
			case 'n', 'r':
				continue
			case '/':
			case 'u':
				var hex [4]byte
				if _, err = io.ReadFull(s.reader, hex[:]); err != nil {
					return n, io.ErrUnexpectedEOF
				}
				code, err := strconv.ParseUint(string(hex[:]), 16, 8)
				if err != nil {
					return n, err
				}
				c = byte(code)
			default:
				return n, errors.New("媒体 Base64 转义无效")
			}
		}
		if c == '\r' || c == '\n' {
			continue
		}
		p[n] = c
		s.count++
		n++
	}
	for n < len(p) && s.pad > 0 {
		p[n] = '='
		n++
		s.pad--
	}
	if n == 0 && s.closed {
		return 0, io.EOF
	}
	return n, nil
}
