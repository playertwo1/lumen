// Local store of summary templates (`Notes/templates.json`).
// Seeds five built-in pt-BR templates and persists user-created custom templates
// atomically via `write_atomic`, with zero telemetry or network calls.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::flow::text::new_id;

pub const DEFAULT_TEMPLATE_ID: &str = "default";
const TEMPLATES_FILE: &str = "templates.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryTemplate {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub instructions: String,
    #[serde(default)]
    pub builtin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryTemplateInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub instructions: String,
}

pub fn builtin_templates() -> Vec<SummaryTemplate> {
    vec![
        SummaryTemplate {
            id: DEFAULT_TEMPLATE_ID.to_string(),
            name: "Padrão".to_string(),
            description: "Resumo equilibrado com decisões, pontos principais e ações.".to_string(),
            instructions: "Destaque o contexto central, o que foi decidido e por quê. Liste até 6 pontos principais claros e todas as ações com responsável e prazo quando mencionados.".to_string(),
            builtin: true,
        },
        SummaryTemplate {
            id: "one_on_one".to_string(),
            name: "Reunião 1:1".to_string(),
            description: "Alinhamento individual, feedbacks, bloqueios e próximos passos.".to_string(),
            instructions: "Estruture o resumo como uma reunião 1:1: destaque alinhamentos, feedbacks trocados, bloqueios ou riscos levantados, desenvolvimento/carreira se houver, e próximos passos acordados por cada pessoa.".to_string(),
            builtin: true,
        },
        SummaryTemplate {
            id: "standup".to_string(),
            name: "Standup".to_string(),
            description: "Progresso recente, foco do dia e impedimentos.".to_string(),
            instructions: "Resuma no estilo daily/standup de forma curta e objetiva: o que avançou, o foco atual, impedimentos que exigem ajuda e ações imediatas com responsáveis.".to_string(),
            builtin: true,
        },
        SummaryTemplate {
            id: "interview".to_string(),
            name: "Entrevista".to_string(),
            description: "Síntese de perfil, pontos fortes, sinais de atenção e próximos passos.".to_string(),
            instructions: "Resuma como notas de entrevista: sintetize o perfil e a experiência discutida, pontos fortes observados, dúvidas ou sinais de atenção citados na conversa e próximos passos do processo.".to_string(),
            builtin: true,
        },
        SummaryTemplate {
            id: "quick_idea".to_string(),
            name: "Ideia Rápida".to_string(),
            description: "Tese central, insights-chave e próximos experimentos curtos.".to_string(),
            instructions: "Capture a tese central da ideia em 2 a 3 frases diretas, destaque os principais insights ou hipóteses nos pontos principais e transforme próximos passos concretos em ações.".to_string(),
            builtin: true,
        },
    ]
}

fn templates_path(notes_dir: &Path) -> PathBuf {
    notes_dir.join(TEMPLATES_FILE)
}

fn is_builtin_id(id: &str) -> bool {
    builtin_templates().iter().any(|t| t.id == id)
}

fn load_custom_templates_in(notes_dir: &Path) -> Vec<SummaryTemplate> {
    let path = templates_path(notes_dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Vec<SummaryTemplate>>(&raw) else {
        return Vec::new();
    };
    parsed
        .into_iter()
        .filter(|t| !t.builtin && !is_builtin_id(&t.id) && !t.name.trim().is_empty())
        .map(|mut t| {
            t.builtin = false;
            t
        })
        .collect()
}

fn persist_custom_templates_in(notes_dir: &Path, custom: &[SummaryTemplate]) -> Result<(), String> {
    crate::platform::ensure_private_dir(notes_dir)
        .map_err(|e| format!("Não foi possível criar a pasta de modelos ({e})."))?;
    let bytes = serde_json::to_vec_pretty(custom)
        .map_err(|e| format!("Não foi possível serializar os modelos ({e})."))?;
    crate::tasks::store::write_atomic(&templates_path(notes_dir), &bytes)
        .map_err(|e| format!("Não foi possível salvar os modelos de resumo ({e})."))
}

pub fn load_templates_in(notes_dir: &Path) -> Vec<SummaryTemplate> {
    let mut all = builtin_templates();
    all.extend(load_custom_templates_in(notes_dir));
    all
}

pub fn load_templates() -> Vec<SummaryTemplate> {
    load_templates_in(&super::folder())
}

pub fn find_template_in(notes_dir: &Path, id: Option<&str>) -> SummaryTemplate {
    let all = load_templates_in(notes_dir);
    if let Some(wanted) = id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = all.iter().find(|t| t.id == wanted) {
            return found.clone();
        }
    }
    all.into_iter()
        .next()
        .unwrap_or_else(|| builtin_templates().remove(0))
}

pub fn find_template(id: Option<&str>) -> SummaryTemplate {
    find_template_in(&super::folder(), id)
}

pub fn save_custom_template_in(
    notes_dir: &Path,
    input: SummaryTemplateInput,
) -> Result<Vec<SummaryTemplate>, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Dê um nome para o modelo de resumo.".into());
    }
    if name.chars().count() > 80 {
        return Err("O nome do modelo pode ter no máximo 80 caracteres.".into());
    }
    let instructions = input.instructions.trim().to_string();
    if instructions.is_empty() {
        return Err("Escreva as instruções do modelo de resumo.".into());
    }
    let description = input.description.trim().to_string();

    let mut custom = load_custom_templates_in(notes_dir);
    let requested_id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    if let Some(ref id) = requested_id {
        if is_builtin_id(id) {
            return Err(
                "Modelos padrão não podem ser alterados. Crie um modelo personalizado.".into(),
            );
        }
        if let Some(existing) = custom.iter_mut().find(|t| t.id == *id) {
            existing.name = name;
            existing.description = description;
            existing.instructions = instructions;
        } else {
            custom.push(SummaryTemplate {
                id: id.clone(),
                name,
                description,
                instructions,
                builtin: false,
            });
        }
    } else {
        custom.push(SummaryTemplate {
            id: format!("custom-{}", new_id()),
            name,
            description,
            instructions,
            builtin: false,
        });
    }

    persist_custom_templates_in(notes_dir, &custom)?;
    Ok(load_templates_in(notes_dir))
}

pub fn save_custom_template(input: SummaryTemplateInput) -> Result<Vec<SummaryTemplate>, String> {
    save_custom_template_in(&super::folder(), input)
}

pub fn delete_custom_template_in(
    notes_dir: &Path,
    id: &str,
) -> Result<Vec<SummaryTemplate>, String> {
    let id = id.trim();
    if is_builtin_id(id) {
        return Err("Modelos padrão não podem ser excluídos.".into());
    }
    let mut custom = load_custom_templates_in(notes_dir);
    let before = custom.len();
    custom.retain(|t| t.id != id);
    if custom.len() == before {
        return Err("Modelo de resumo não encontrado.".into());
    }
    persist_custom_templates_in(notes_dir, &custom)?;
    Ok(load_templates_in(notes_dir))
}

pub fn delete_custom_template(id: &str) -> Result<Vec<SummaryTemplate>, String> {
    delete_custom_template_in(&super::folder(), id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-templates-test-{}-{}-{}",
            tag,
            std::process::id(),
            new_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn seeds_five_builtin_pt_br_templates() {
        let dir = temp_dir("seed");
        let list = load_templates_in(&dir);
        assert_eq!(list.len(), 5);
        let names: Vec<&str> = list.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "Padrão",
                "Reunião 1:1",
                "Standup",
                "Entrevista",
                "Ideia Rápida"
            ]
        );
        assert!(list.iter().all(|t| t.builtin));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_template_crud_persists_atomically_and_protects_builtins() {
        let dir = temp_dir("crud");
        let created = save_custom_template_in(
            &dir,
            SummaryTemplateInput {
                id: None,
                name: "Discovery Cliente".into(),
                description: "Dores, oportunidades e próximos passos".into(),
                instructions: "Foque em dores relatadas e evidências de valor.".into(),
            },
        )
        .unwrap();
        assert_eq!(created.len(), 6);
        let custom = created.iter().find(|t| !t.builtin).unwrap().clone();
        assert_eq!(custom.name, "Discovery Cliente");
        assert!(dir.join(TEMPLATES_FILE).exists());

        // Reload from disk.
        let reloaded = load_templates_in(&dir);
        assert_eq!(reloaded.len(), 6);
        assert_eq!(
            find_template_in(&dir, Some(&custom.id)).name,
            "Discovery Cliente"
        );

        // Update custom template.
        let updated = save_custom_template_in(
            &dir,
            SummaryTemplateInput {
                id: Some(custom.id.clone()),
                name: "Discovery B2B".into(),
                description: "Atualizado".into(),
                instructions: "Destaque riscos de adoção.".into(),
            },
        )
        .unwrap();
        assert_eq!(updated.len(), 6);
        assert_eq!(
            find_template_in(&dir, Some(&custom.id)).name,
            "Discovery B2B"
        );

        // Built-ins cannot be edited or deleted.
        assert!(save_custom_template_in(
            &dir,
            SummaryTemplateInput {
                id: Some("one_on_one".into()),
                name: "Alterado".into(),
                description: "".into(),
                instructions: "Teste".into(),
            }
        )
        .is_err());
        assert!(delete_custom_template_in(&dir, "one_on_one").is_err());

        // Delete custom template.
        let after_delete = delete_custom_template_in(&dir, &custom.id).unwrap();
        assert_eq!(after_delete.len(), 5);
        assert_eq!(
            find_template_in(&dir, Some(&custom.id)).id,
            DEFAULT_TEMPLATE_ID
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
