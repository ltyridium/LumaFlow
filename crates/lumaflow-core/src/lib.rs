pub mod color;
pub mod package;
pub mod batch;
pub mod output;
pub mod eval;
pub mod legacy;
pub mod model;
pub mod modulation;
pub mod music;
pub mod param;
pub mod protocol;
pub mod validate;

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreError {
    InvalidColor(String),
    UnknownReference { kind: &'static str, id: String },
    InvalidArgument(String),
    ProtocolError(String),
    ValidationFailed(Vec<validate::ValidationIssue>),
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CoreError::InvalidColor(c) => write!(f, "invalid color: {c}"),
            CoreError::UnknownReference { kind, id } => write!(f, "unknown {kind}: {id}"),
            CoreError::InvalidArgument(msg) => write!(f, "invalid argument: {msg}"),
            CoreError::ProtocolError(msg) => write!(f, "protocol error: {msg}"),
            CoreError::ValidationFailed(issues) => {
                write!(f, "validation failed ({} issue(s))", issues.len())
            }
        }
    }
}

impl std::error::Error for CoreError {}
