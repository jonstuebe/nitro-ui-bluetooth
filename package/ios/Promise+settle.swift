internal import NitroModules

extension Promise {
  /// Completes the Promise from a completion-handler result, which is how the
  /// central and peripheral links report back from their queue.
  func settle(_ result: Result<T, any Error>) {
    switch result {
    case .success(let value): resolve(result: value)
    case .failure(let error): reject(error: error)
    }
  }
}
