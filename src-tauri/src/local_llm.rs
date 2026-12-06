use crate::sidecar::PI_TURN_CANCELLED_ERR;
use crate::types::{LocalLlmChatRequest, LocalLlmChatResponse, LocalLlmProviderStatus};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Notify;

#[derive(Debug, Clone, Copy)]
pub struct LocalProviderMeta {
    pub id: &'static str,
    pub label: &'static str,
    pub default_url: &'static str,
}

pub const LOCAL_PROVIDERS: &[LocalProviderMeta] = &[
    LocalProviderMeta {
        id: "ollama",
        label: "Ollama",
        default_url: "http://127.0.0.1:11434",
    },
    LocalProviderMeta {
        id: "lmstudio",
        label: "LM Studio",
        default_url: "http://127.0.0.1:1234",
    },
    LocalProviderMeta {
        id: "llamacpp",
        label: "llama.cpp",
        default_url: "http://127.0.0.1:8080",
    },
];

pub fn lookup_provider_meta(provider: &str) -> LocalProviderMeta {
    let norm = provider.trim().to_ascii_lowercase();
    LOCAL_PROVIDERS
        .iter()
        .copied()
        .find(|m| m.id == norm)
        .unwrap_or(LocalProviderMeta {
            id: "ollama",
            label: "Ollama",
            default_url: "http://127.0.0.1:11434",
        })
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedHttpUrl {
    host: String,
    port: u16,
    base_path: String,
}

fn parse_http_base_url(raw: &str) -> Result<ParsedHttpUrl, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("local LLM base URL cannot be empty".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("local LLM base URL contains invalid characters".to_string());
    }
    let without_scheme = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("HTTP://"))
        .ok_or_else(|| {
            format!("local LLM URL must start with http:// (got '{trimmed}')")
        })?;
    let (authority, base_path) = match without_scheme.find('/') {
        Some(idx) => (
            &without_scheme[..idx],
            without_scheme[idx..].trim_end_matches('/').to_string(),
        ),
        None => (without_scheme, String::new()),
    };
    if authority.is_empty() {
        return Err(format!("missing host in URL '{trimmed}'"));
    }

    let (host, port) = if authority.starts_with('[') {
        let close = authority
            .find(']')
            .ok_or_else(|| format!("invalid IPv6 host in '{trimmed}'"))?;
        let h = &authority[1..close];
        let rest = &authority[close + 1..];
        let p = if let Some(p_str) = rest.strip_prefix(':') {
            p_str
                .parse::<u16>()
                .map_err(|_| format!("invalid port in '{trimmed}'"))?
        } else {
            80
        };
        (h.to_string(), p)
    } else if let Some(colon) = authority.rfind(':') {
        let h = &authority[..colon];
        let p_str = &authority[colon + 1..];
        let p = p_str
            .parse::<u16>()
            .map_err(|_| format!("invalid port in '{trimmed}'"))?;
        (h.to_string(), p)
    } else {
        (authority.to_string(), 80)
    };

    if host.is_empty() {
        return Err(format!("empty host in URL '{trimmed}'"));
    }

    Ok(ParsedHttpUrl {
        host,
        port,
        base_path,
    })
}

fn decode_chunked_body(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let Some(crlf_rel) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let size_line = std::str::from_utf8(&raw[pos..pos + crlf_rel])
            .map_err(|e| format!("invalid chunked header: {e}"))?
            .trim();
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_part, 16)
            .map_err(|e| format!("invalid chunk size '{hex_part}': {e}"))?;
        pos += crlf_rel + 2;
        if chunk_len == 0 {
            break;
        }
        if pos + chunk_len > raw.len() {
            out.extend_from_slice(&raw[pos..]);
            break;
        }
        out.extend_from_slice(&raw[pos..pos + chunk_len]);
        pos += chunk_len;
        if pos + 2 <= raw.len() && &raw[pos..pos + 2] == b"\r\n" {
            pos += 2;
        }
    }
    Ok(out)
}

fn parse_http_response(raw: &[u8]) -> Result<(u16, String), String> {
    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "malformed HTTP response from local LLM server".to_string())?;
    let header_bytes = &raw[..header_end];
    let body_bytes = &raw[header_end + 4..];

    let header_text = String::from_utf8_lossy(header_bytes);
    let mut lines = header_text.lines();
    let status_line = lines.next().unwrap_or("");
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("invalid HTTP status line: '{status_line}'"))?;

    let mut is_chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("transfer-encoding")
                && v.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            }
        }
    }

    let final_bytes = if is_chunked {
        decode_chunked_body(body_bytes)?
    } else {
        body_bytes.to_vec()
    };
    let body = String::from_utf8_lossy(&final_bytes).to_string();
    Ok((status_code, body))
}

async fn http_request(
    parsed: &ParsedHttpUrl,
    method: &str,
    path: &str,
    body: Option<&str>,
    timeout_duration: Duration,
) -> Result<(u16, String), String> {
    let addr = if parsed.host.contains(':') {
        format!("[{}]:{}", parsed.host, parsed.port)
    } else {
        format!("{}:{}", parsed.host, parsed.port)
    };

    let full_path = format!("{}{}", parsed.base_path, path);
    let host_header = if parsed.port == 80 {
        parsed.host.clone()
    } else {
        format!("{}:{}", parsed.host, parsed.port)
    };

    let payload = body.unwrap_or("");
    let mut request = format!(
        "{method} {full_path} HTTP/1.1\r\nHost: {host_header}\r\nAccept: application/json\r\nConnection: close\r\n"
    );
    if body.is_some() {
        request.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            payload.len()
        ));
    }
    request.push_str("\r\n");
    request.push_str(payload);

    let fut = async {
        let mut stream = TcpStream::connect(&addr)
            .await
            .map_err(|e| format!("connection failed ({addr}): {e}"))?;
        stream
            .write_all(request.as_bytes())
            .await
            .map_err(|e| format!("write failed ({addr}): {e}"))?;
        let mut buf = Vec::with_capacity(8192);
        stream
            .read_to_end(&mut buf)
            .await
            .map_err(|e| format!("read failed ({addr}): {e}"))?;
        parse_http_response(&buf)
    };

    tokio::time::timeout(timeout_duration, fut)
        .await
        .map_err(|_| format!("timed out contacting {addr}"))?
}

fn extract_models_from_json(raw: &str) -> Vec<String> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    let mut push_unique = |name: &str| {
        let trimmed = name.trim();
        if !trimmed.is_empty() && !out.iter().any(|m| m == trimmed) {
            out.push(trimmed.to_string());
        }
    };

    // OpenAI / LM Studio / llama.cpp `/v1/models`: { "data": [{ "id": "..." }] }
    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                push_unique(id);
            }
        }
    }
    // Ollama `/api/tags`: { "models": [{ "name": "qwen2.5-coder:7b" }] }
    if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(name) = item
                .get("name")
                .and_then(|v| v.as_str())
                .or_else(|| item.get("model").and_then(|v| v.as_str()))
            {
                push_unique(name);
            }
        }
    }
    // llama.cpp `/props`: { "default_generation_settings": { "model": "..." } } or { "model_alias": "..." }
    if let Some(alias) = val.get("model_alias").and_then(|v| v.as_str()) {
        push_unique(alias);
    }
    if let Some(model) = val
        .get("default_generation_settings")
        .and_then(|g| g.get("model"))
        .and_then(|v| v.as_str())
    {
        let file_name = model.rsplit('/').next().unwrap_or(model);
        push_unique(file_name);
    }
    out
}

pub async fn probe_local_llm_provider(
    provider: &str,
    base_url_override: Option<&str>,
) -> LocalLlmProviderStatus {
    let meta = lookup_provider_meta(provider);
    let effective_url = base_url_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(meta.default_url)
        .trim_end_matches('/')
        .to_string();

    let parsed = match parse_http_base_url(&effective_url) {
        Ok(p) => p,
        Err(err) => {
            return LocalLlmProviderStatus {
                provider: meta.id.to_string(),
                label: meta.label.to_string(),
                base_url: effective_url,
                online: false,
                models: Vec::new(),
                error: Some(err),
            };
        }
    };

    let probe_timeout = Duration::from_millis(1500);
    let endpoints: &[&str] = match meta.id {
        "ollama" => &["/api/tags", "/v1/models"],
        "llamacpp" => &["/v1/models", "/props"],
        _ => &["/v1/models"],
    };

    let mut last_err: Option<String> = None;
    let mut online = false;
    let mut discovered: Vec<String> = Vec::new();

    for ep in endpoints {
        match http_request(&parsed, "GET", ep, None, probe_timeout).await {
            Ok((status, body)) if (200..300).contains(&status) => {
                online = true;
                for m in extract_models_from_json(&body) {
                    if !discovered.contains(&m) {
                        discovered.push(m);
                    }
                }
                if !discovered.is_empty() {
                    break;
                }
            }
            Ok((status, _)) => {
                online = status < 500;
                last_err = Some(format!("HTTP {status} from {ep}"));
            }
            Err(err) => {
                last_err = Some(err);
            }
        }
    }

    LocalLlmProviderStatus {
        provider: meta.id.to_string(),
        label: meta.label.to_string(),
        base_url: effective_url,
        online,
        models: discovered,
        error: if online { None } else { last_err },
    }
}

pub async fn discover_local_llm_providers(
    url_overrides: Option<HashMap<String, String>>,
) -> Vec<LocalLlmProviderStatus> {
    let overrides = url_overrides.unwrap_or_default();
    let ollama_url = overrides.get("ollama").map(|s| s.as_str());
    let lmstudio_url = overrides.get("lmstudio").map(|s| s.as_str());
    let llamacpp_url = overrides.get("llamacpp").map(|s| s.as_str());

    let (o, lm, lc) = tokio::join!(
        probe_local_llm_provider("ollama", ollama_url),
        probe_local_llm_provider("lmstudio", lmstudio_url),
        probe_local_llm_provider("llamacpp", llamacpp_url),
    );
    vec![o, lm, lc]
}

fn extract_chat_reply(raw: &str) -> Result<String, String> {
    let val: serde_json::Value = serde_json::from_str(raw)
        .map_err(|e| format!("invalid JSON response from local LLM: {e}"))?;

    // OpenAI-compatible `/v1/chat/completions`
    if let Some(content) = val
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|first| first.get("message"))
        .and_then(|msg| msg.get("content"))
        .and_then(|s| s.as_str())
    {
        return Ok(content.to_string());
    }

    // Ollama native `/api/chat`
    if let Some(content) = val
        .get("message")
        .and_then(|msg| msg.get("content"))
        .and_then(|s| s.as_str())
    {
        return Ok(content.to_string());
    }

    if let Some(err_msg) = val
        .get("error")
        .and_then(|e| e.as_str().or_else(|| e.get("message").and_then(|m| m.as_str())))
    {
        return Err(format!("local LLM error: {err_msg}"));
    }

    Err("local LLM returned an empty response".to_string())
}

pub async fn send_local_llm_chat(
    req: LocalLlmChatRequest,
) -> Result<LocalLlmChatResponse, String> {
    send_local_llm_chat_cancellable(
        req,
        Arc::new(AtomicBool::new(false)),
        Arc::new(Notify::new()),
    )
    .await
}

pub async fn send_local_llm_chat_cancellable(
    req: LocalLlmChatRequest,
    cancel_flag: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
) -> Result<LocalLlmChatResponse, String> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(PI_TURN_CANCELLED_ERR.to_string());
    }
    let meta = lookup_provider_meta(&req.provider);
    let base_url = if req.base_url.trim().is_empty() {
        meta.default_url
    } else {
        req.base_url.trim()
    };
    let model = req.model.trim();
    if model.is_empty() {
        return Err("local LLM model must be specified".to_string());
    }
    let parsed = parse_http_base_url(base_url)?;

    let mut messages = Vec::with_capacity(req.messages.len() + 1);
    if !req.system_prompt.trim().is_empty() {
        messages.push(serde_json::json!({
            "role": "system",
            "content": req.system_prompt,
        }));
    }
    for msg in &req.messages {
        messages.push(serde_json::json!({
            "role": msg.role,
            "content": msg.content,
        }));
    }

    let payload = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": false,
        "temperature": 0.4,
    })
    .to_string();

    let chat_timeout = Duration::from_secs(180);
    let (status, body) = tokio::select! {
        res = http_request(&parsed, "POST", "/v1/chat/completions", Some(&payload), chat_timeout) => res?,
        _ = cancel_notify.notified() => return Err(PI_TURN_CANCELLED_ERR.to_string()),
    };

    if cancel_flag.load(Ordering::SeqCst) {
        return Err(PI_TURN_CANCELLED_ERR.to_string());
    }

    if (200..300).contains(&status) {
        let reply_text = extract_chat_reply(&body)?;
        return Ok(LocalLlmChatResponse {
            reply_text,
            model: model.to_string(),
            provider: meta.id.to_string(),
        });
    }

    // Fallback to Ollama native `/api/chat` if `/v1/chat/completions` returned 404
    if meta.id == "ollama" && status == 404 {
        let (st2, body2) = tokio::select! {
            res = http_request(&parsed, "POST", "/api/chat", Some(&payload), chat_timeout) => res?,
            _ = cancel_notify.notified() => return Err(PI_TURN_CANCELLED_ERR.to_string()),
        };
        if (200..300).contains(&st2) {
            let reply_text = extract_chat_reply(&body2)?;
            return Ok(LocalLlmChatResponse {
                reply_text,
                model: model.to_string(),
                provider: meta.id.to_string(),
            });
        }
        return Err(format!("Ollama /api/chat failed (HTTP {st2}): {}", body2.trim()));
    }

    Err(format!(
        "{} returned HTTP {}: {}",
        meta.label,
        status,
        body.trim().chars().take(400).collect::<String>()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_and_rejects_invalid_local_urls() {
        let ok = parse_http_base_url("http://127.0.0.1:11434/").unwrap();
        assert_eq!(ok.host, "127.0.0.1");
        assert_eq!(ok.port, 11434);
        assert_eq!(ok.base_path, "");

        let with_path = parse_http_base_url("http://localhost:1234/api/").unwrap();
        assert_eq!(with_path.host, "localhost");
        assert_eq!(with_path.port, 1234);
        assert_eq!(with_path.base_path, "/api");

        assert!(parse_http_base_url("https://example.com").is_err());
        assert!(parse_http_base_url("file:///etc/passwd").is_err());
        assert!(parse_http_base_url("").is_err());
    }

    #[test]
    fn extracts_models_from_ollama_openai_and_llamacpp_payloads() {
        let ollama = r#"{"models":[{"name":"qwen2.5-coder:7b"},{"name":"llama3.2:latest"}]}"#;
        assert_eq!(
            extract_models_from_json(ollama),
            vec!["qwen2.5-coder:7b", "llama3.2:latest"]
        );

        let openai = r#"{"data":[{"id":"deepseek-r1-distill-qwen-7b"},{"id":"mistral-7b"}]}"#;
        assert_eq!(
            extract_models_from_json(openai),
            vec!["deepseek-r1-distill-qwen-7b", "mistral-7b"]
        );

        let props = r#"{"default_generation_settings":{"model":"/models/qwen2.5-14b.gguf"}}"#;
        assert_eq!(extract_models_from_json(props), vec!["qwen2.5-14b.gguf"]);
    }

    #[test]
    fn parses_chunked_http_response_and_chat_reply() {
        let json = r#"{"choices":[{"message":{"content":"Ola do modelo local!"}}]}"#;
        let raw = format!(
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            json.len(),
            json
        );
        let (status, body) = parse_http_response(raw.as_bytes()).unwrap();
        assert_eq!(status, 200);
        assert_eq!(extract_chat_reply(&body).unwrap(), "Ola do modelo local!");
    }
}
