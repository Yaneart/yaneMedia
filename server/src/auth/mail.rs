use lettre::{
    Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType},
    transport::smtp::authentication::Credentials,
};
use std::{env, time::Duration};

pub(crate) struct Mail {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

pub(crate) enum Failure {
    Rejected,
    Unknown,
}

impl Mail {
    pub fn load() -> Option<Self> {
        fn value(name: &str) -> Option<String> {
            env::var(name)
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
        }
        let host = value("SMTP_HOST")?;
        let port: u16 = value("SMTP_PORT")
            .as_deref()
            .unwrap_or("587")
            .parse()
            .ok()?;
        if port == 0 {
            return None;
        }
        let from = value("MAIL_FROM")?.parse().ok()?;
        let password = env::var("SMTP_PASSWORD").ok().filter(|s| !s.is_empty())?;
        let auth = Credentials::new(value("SMTP_USER")?, password);
        let builder = if port == 465 {
            AsyncSmtpTransport::<Tokio1Executor>::relay(&host)
        } else {
            AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&host)
        }
        .ok()?;
        Some(Self {
            from,
            transport: builder
                .port(port)
                .credentials(auth)
                .timeout(Some(Duration::from_secs(10)))
                .build(),
        })
    }

    pub async fn send(&self, email: Address, url: &str) -> Result<(), Failure> {
        const LOGO: &str = "yane-logo@yanemedia";
        let text = format!(
            "Подтвердите почту\n\nПосле подтверждения вы сможете войти в аккаунт.\n{url}\n\nСсылка действует 24 часа.\nЕсли это не вы, проигнорируйте письмо."
        );
        let html = format!(include_str!("verification.html"), link = url, logo = LOGO);
        let logo = Attachment::new_inline_with_name(LOGO.into(), "yane-logo.png".into()).body(
            include_bytes!("../../../backend/assets/yane-logo.png").to_vec(),
            ContentType::parse("image/png").unwrap(),
        );
        let message = Message::builder()
            .from(self.from.clone())
            .to(Mailbox::new(None, email))
            .subject("Подтверждение email в yaneMedia")
            .multipart(
                MultiPart::alternative()
                    .singlepart(SinglePart::plain(text))
                    .multipart(
                        MultiPart::related()
                            .singlepart(SinglePart::html(html))
                            .singlepart(logo),
                    ),
            )
            .map_err(|_| Failure::Rejected)?;
        self.deliver(message).await
    }

    pub async fn reset(&self, email: Address, url: &str) -> Result<(), Failure> {
        let text = format!(
            "Чтобы задать новый пароль, перейдите по ссылке:\n{url}\n\nСсылка действует один час и может быть использована только один раз.\nЕсли вы не запрашивали сброс пароля, проигнорируйте письмо."
        );
        let message = Message::builder()
            .from(self.from.clone())
            .to(Mailbox::new(None, email))
            .subject("Сброс пароля в yaneMedia")
            .header(ContentType::TEXT_PLAIN)
            .body(text)
            .map_err(|_| Failure::Rejected)?;
        self.deliver(message).await
    }

    async fn deliver(&self, message: Message) -> Result<(), Failure> {
        match tokio::time::timeout(Duration::from_secs(20), self.transport.send(message)).await {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(e)) if e.is_permanent() || e.is_transient() => Err(Failure::Rejected),
            _ => Err(Failure::Unknown),
        }
    }
}
