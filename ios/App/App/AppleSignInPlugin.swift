import AuthenticationServices
import Capacitor

/// Native "Sign in with Apple" sheet for the web app.
///
/// JS: `await Capacitor.Plugins.AppleSignIn.authorize({ nonce: sha256Hex(rawNonce) })`
/// resolves to `{ identityToken, email }`; the page then hands the token and the
/// raw nonce to Supabase (`signInWithIdToken`). Cancelling rejects with code "CANCELLED".
@objc(AppleSignInPlugin)
public class AppleSignInPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppleSignInPlugin"
    public let jsName = "AppleSignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise)
    ]

    private var pending: CAPPluginCall?

    @objc func authorize(_ call: CAPPluginCall) {
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.email]
        request.nonce = call.getString("nonce")
        DispatchQueue.main.async {
            self.pending?.reject("Another sign-in was started.", "CANCELLED")
            self.pending = call
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }
}

extension AppleSignInPlugin: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    public func authorizationController(controller: ASAuthorizationController,
                                        didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = pending else { return }
        pending = nil
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let data = credential.identityToken,
              let token = String(data: data, encoding: .utf8) else {
            call.reject("Apple didn't return a sign-in token.")
            return
        }
        call.resolve(["identityToken": token, "email": credential.email ?? ""])
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = pending else { return }
        pending = nil
        let code = (error as? ASAuthorizationError)?.code
        if code == .canceled {
            call.reject("Sign in with Apple was cancelled.", "CANCELLED")
        } else if code == .unknown {
            // Typically: no Apple Account on the device, or the app lacks the capability.
            call.reject("Sign in with Apple isn't available. Check that this iPhone is signed in to an Apple Account (Settings).", "UNAVAILABLE", error)
        } else {
            call.reject(error.localizedDescription, "FAILED", error)
        }
    }
}
