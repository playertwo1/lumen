//! Codec dos quadros do Native Messaging do Firefox: 4 bytes com o tamanho do corpo em
//! little-endian, seguidos do JSON em UTF-8. Não guarda nada e não conhece o conteúdo.

use std::fmt;
use std::io::{self, Read, Write};

use serde_json::Value;

/// Maior corpo aceito, nos dois sentidos (o Firefox também limita a 1 MB).
pub const LIMITE: usize = 1024 * 1024;

#[derive(Debug)]
pub enum Erro {
    /// Falha de leitura ou escrita no stdin/stdout.
    Io(io::Error),
    /// O cabeçalho anuncia (ou o corpo tem) mais que `LIMITE` bytes. Nada é alocado.
    Tamanho(usize),
    /// O corpo não é um JSON válido em UTF-8.
    Json,
    /// A entrada acabou no meio de um cabeçalho ou de um corpo.
    Truncado,
}

impl fmt::Display for Erro {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Mensagens fixas: nunca o conteúdo do quadro.
        match self {
            Erro::Io(erro) => write!(f, "falha de entrada ou saída: {erro}"),
            Erro::Tamanho(n) => write!(f, "quadro de {n} bytes, acima de 1 MB"),
            Erro::Json => write!(f, "quadro com JSON inválido"),
            Erro::Truncado => write!(f, "quadro truncado"),
        }
    }
}

impl From<io::Error> for Erro {
    fn from(erro: io::Error) -> Self {
        Erro::Io(erro)
    }
}

/// Lê o próximo quadro. `Ok(None)` quando a entrada termina exatamente entre dois quadros.
pub fn ler_quadro(entrada: &mut impl Read) -> Result<Option<Value>, Erro> {
    let mut cabecalho = [0u8; 4];
    let lidos = preencher(entrada, &mut cabecalho)?;
    if lidos == 0 {
        return Ok(None);
    }
    if lidos < cabecalho.len() {
        return Err(Erro::Truncado);
    }
    let tamanho = u32::from_le_bytes(cabecalho) as usize;
    if tamanho > LIMITE {
        return Err(Erro::Tamanho(tamanho));
    }
    let mut corpo = vec![0u8; tamanho];
    if preencher(entrada, &mut corpo)? < tamanho {
        return Err(Erro::Truncado);
    }
    serde_json::from_slice(&corpo)
        .map(Some)
        .map_err(|_| Erro::Json)
}

/// Escreve um quadro com o cabeçalho de tamanho e o JSON.
pub fn escrever_quadro(saida: &mut impl Write, valor: &Value) -> Result<(), Erro> {
    let corpo = serde_json::to_vec(valor).map_err(|_| Erro::Json)?;
    if corpo.len() > LIMITE {
        return Err(Erro::Tamanho(corpo.len()));
    }
    // Cabe em u32: o limite acima é de 1 MB.
    saida.write_all(&(corpo.len() as u32).to_le_bytes())?;
    saida.write_all(&corpo)?;
    saida.flush()?;
    Ok(())
}

/// Preenche `buf` o quanto a entrada der; devolve quantos bytes entraram (menos que o total só no fim).
fn preencher(entrada: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        match entrada.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => total += n,
            Err(erro) if erro.kind() == io::ErrorKind::Interrupted => continue,
            Err(erro) => return Err(erro),
        }
    }
    Ok(total)
}

#[cfg(test)]
mod testes {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    fn quadro_bruto(corpo: &[u8]) -> Vec<u8> {
        let mut v = (corpo.len() as u32).to_le_bytes().to_vec();
        v.extend_from_slice(corpo);
        v
    }

    #[test]
    fn ida_e_volta() {
        let mut fio = Vec::new();
        escrever_quadro(&mut fio, &json!({"tipo": "ping", "acento": "ção"})).unwrap();
        assert_eq!(&fio[..4], &(fio.len() as u32 - 4).to_le_bytes());
        let lido = ler_quadro(&mut Cursor::new(fio)).unwrap();
        assert_eq!(lido, Some(json!({"tipo": "ping", "acento": "ção"})));
    }

    #[test]
    fn dois_quadros_seguidos_e_fim_limpo() {
        let mut fio = Vec::new();
        escrever_quadro(&mut fio, &json!({"n": 1})).unwrap();
        escrever_quadro(&mut fio, &json!({"n": 2})).unwrap();
        let mut entrada = Cursor::new(fio);
        assert_eq!(ler_quadro(&mut entrada).unwrap(), Some(json!({"n": 1})));
        assert_eq!(ler_quadro(&mut entrada).unwrap(), Some(json!({"n": 2})));
        assert_eq!(ler_quadro(&mut entrada).unwrap(), None);
    }

    #[test]
    fn entrada_vazia_e_none() {
        assert_eq!(ler_quadro(&mut Cursor::new(Vec::new())).unwrap(), None);
    }

    #[test]
    fn quadro_acima_de_1_mb_e_recusado_sem_corpo() {
        // Só o cabeçalho: se o codec tentasse ler o corpo, falharia com Truncado.
        let cabecalho = ((LIMITE + 1) as u32).to_le_bytes().to_vec();
        let erro = ler_quadro(&mut Cursor::new(cabecalho)).unwrap_err();
        assert!(matches!(erro, Erro::Tamanho(n) if n == LIMITE + 1));
    }

    #[test]
    fn quadro_de_exatamente_1_mb_e_aceito() {
        let texto = "a".repeat(LIMITE - 2);
        let corpo = format!("\"{texto}\"");
        assert_eq!(corpo.len(), LIMITE);
        let lido = ler_quadro(&mut Cursor::new(quadro_bruto(corpo.as_bytes()))).unwrap();
        assert_eq!(lido, Some(Value::String(texto)));
    }

    #[test]
    fn json_invalido_e_recusado() {
        let erro = ler_quadro(&mut Cursor::new(quadro_bruto(b"{nao e json"))).unwrap_err();
        assert!(matches!(erro, Erro::Json));
    }

    #[test]
    fn utf8_invalido_e_recusado() {
        let erro = ler_quadro(&mut Cursor::new(quadro_bruto(&[b'"', 0xff, b'"']))).unwrap_err();
        assert!(matches!(erro, Erro::Json));
    }

    #[test]
    fn quadro_truncado_e_erro() {
        // Corpo menor que o anunciado.
        let mut bruto = 10u32.to_le_bytes().to_vec();
        bruto.extend_from_slice(b"{}");
        let erro = ler_quadro(&mut Cursor::new(bruto)).unwrap_err();
        assert!(matches!(erro, Erro::Truncado));
    }

    #[test]
    fn cabecalho_truncado_e_erro() {
        let erro = ler_quadro(&mut Cursor::new(vec![1u8, 0])).unwrap_err();
        assert!(matches!(erro, Erro::Truncado));
    }

    #[test]
    fn escrita_acima_de_1_mb_e_recusada() {
        let grande = json!("a".repeat(LIMITE));
        let mut fio = Vec::new();
        let erro = escrever_quadro(&mut fio, &grande).unwrap_err();
        assert!(matches!(erro, Erro::Tamanho(_)));
        assert!(fio.is_empty());
    }
}
