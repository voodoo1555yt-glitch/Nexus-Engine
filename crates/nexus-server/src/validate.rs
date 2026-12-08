//! Input validation helpers and a JSON extractor with structured errors.

use axum::{
    extract::{rejection::JsonRejection, FromRequest, Request},
    Json,
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::error::ApiError;

/// Like `axum::Json`, but malformed bodies produce a structured `ApiError`.
pub struct ApiJson<T>(pub T);

impl<S, T> FromRequest<S> for ApiJson<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(v)) => Ok(ApiJson(v)),
            Err(JsonRejection::MissingJsonContentType(_)) => Err(ApiError::BadRequest(
                "expected Content-Type: application/json".into(),
            )),
            Err(e) => Err(ApiError::BadRequest(format!(
                "invalid JSON body: {}",
                e.body_text()
            ))),
        }
    }
}

/// Collects field errors and turns them into a single validation error.
#[derive(Default)]
pub struct Validator {
    errors: Map<String, Value>,
}

impl Validator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn check(&mut self, ok: bool, field: &str, message: &str) -> &mut Self {
        if !ok && !self.errors.contains_key(field) {
            self.errors
                .insert(field.into(), Value::String(message.into()));
        }
        self
    }

    pub fn finish(&mut self) -> Result<(), ApiError> {
        if self.errors.is_empty() {
            Ok(())
        } else {
            Err(ApiError::Validation(std::mem::take(&mut self.errors)))
        }
    }
}

pub fn is_valid_email(email: &str) -> bool {
    if email.len() > 254 || email.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    match email.split_once('@') {
        Some((local, domain)) => {
            !local.is_empty()
                && local.len() <= 64
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !domain.contains('@')
        }
        None => false,
    }
}

/// Password policy: 10..=128 chars, not all the same character class.
pub fn password_problem(password: &str) -> Option<&'static str> {
    let len = password.chars().count();
    if len < 10 {
        return Some("must be at least 10 characters");
    }
    if len > 128 {
        return Some("must be at most 128 characters");
    }
    let has_alpha = password.chars().any(|c| c.is_alphabetic());
    let has_other = password.chars().any(|c| !c.is_alphabetic());
    if !(has_alpha && has_other) {
        return Some("must contain letters and at least one digit or symbol");
    }
    None
}

/// Slugs: 2-63 chars, lowercase alphanumerics and single hyphens, no leading/trailing hyphen.
pub fn is_valid_slug(slug: &str) -> bool {
    let len = slug.len();
    (2..=63).contains(&len)
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && !slug.contains("--")
}

/// Derive a slug from a display name.
pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let mut s = out.trim_end_matches('-').to_string();
    s.truncate(63);
    s.trim_end_matches('-').to_string()
}

/// Parse a path id; malformed ids are reported as "not found" rather than leaking parser errors.
pub fn parse_uuid(s: &str, what: &'static str) -> Result<uuid::Uuid, ApiError> {
    uuid::Uuid::parse_str(s).map_err(|_| ApiError::NotFound(what))
}

pub fn clean_text(s: &str) -> String {
    s.trim()
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails() {
        assert!(is_valid_email("dev@nexus.dev"));
        assert!(!is_valid_email("dev@nexus"));
        assert!(!is_valid_email("@nexus.dev"));
        assert!(!is_valid_email("dev nexus@x.io"));
        assert!(!is_valid_email("dev@.io"));
    }

    #[test]
    fn passwords() {
        assert!(password_problem("short1").is_some());
        assert!(password_problem("onlylettersherex").is_some());
        assert!(password_problem("1234567890123").is_some());
        assert!(password_problem("good password 1").is_none());
    }

    #[test]
    fn slugs() {
        assert!(is_valid_slug("my-game"));
        assert!(!is_valid_slug("-bad"));
        assert!(!is_valid_slug("Bad"));
        assert!(!is_valid_slug("a"));
        assert!(!is_valid_slug("a--b"));
        assert_eq!(slugify("  My Cool Game!! v2 "), "my-cool-game-v2");
        assert_eq!(slugify("***"), "");
    }
}
