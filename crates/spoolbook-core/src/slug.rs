/// Turns a display name into a stable, file-safe id: lowercase ASCII letters,
/// digits and single dashes. `+` becomes `plus` so "PLA+" and "PLA" stay apart.
pub fn slugify(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut dash = false;
    for ch in s.chars() {
        let mapped: Option<&str> = match ch {
            '+' => Some("plus"),
            '&' => Some("and"),
            _ => None,
        };
        if let Some(word) = mapped {
            if !out.is_empty() && !dash {
                out.push('-');
            }
            out.push_str(word);
            dash = false;
            continue;
        }
        let c = deaccent(ch);
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            dash = false;
        } else if !out.is_empty() && !dash {
            out.push('-');
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn deaccent(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        _ => c,
    }
}

#[cfg(test)]
mod tests {
    use super::slugify;

    #[test]
    fn slugs() {
        assert_eq!(slugify("SUNLU PLA+ 2.0"), "sunlu-pla-plus-2-0");
        assert_eq!(slugify("Bambu Lab"), "bambu-lab");
        assert_eq!(slugify("  PETG--HF "), "petg-hf");
        assert_eq!(slugify("Overture TPU 95A"), "overture-tpu-95a");
    }
}
