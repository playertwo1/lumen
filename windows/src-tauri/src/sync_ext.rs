//! Mutex que sobrevive a um pânico.
//!
//! Com `std::sync::Mutex`, um pânico com o lock preso deixa o mutex "envenenado": todo
//! `lock().unwrap()` seguinte também entra em pânico, e um erro numa thread derruba a ilha
//! inteira. `lock_or_recover` devolve o guard mesmo assim (o mesmo que o `parking_lot` faz),
//! e o estado guardado continua valendo.

use std::sync::{Mutex, MutexGuard};

pub trait LockExt<T> {
    fn lock_or_recover(&self) -> MutexGuard<'_, T>;
}

impl<T> LockExt<T> for Mutex<T> {
    fn lock_or_recover(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn recupera_mutex_envenenado() {
        let m = Arc::new(Mutex::new(1));
        let m2 = Arc::clone(&m);
        let _ = std::thread::spawn(move || {
            let mut g = m2.lock().unwrap();
            *g = 2;
            panic!("pânico com o lock preso");
        })
        .join();
        assert!(m.is_poisoned());
        assert_eq!(*m.lock_or_recover(), 2);
        *m.lock_or_recover() = 3;
        assert_eq!(*m.lock_or_recover(), 3);
    }
}
