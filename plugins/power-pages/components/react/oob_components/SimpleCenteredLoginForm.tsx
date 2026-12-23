import React, { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { User, Mail, Lock, MapPin } from "lucide-react";
import { cn, type OOBStyle, type OOBImageOverlay, overlayClass } from "@/lib/utils";

interface SimpleCenteredLoginFormProps {
  style?: OOBStyle;
  title?: string;
  subtitle?: string;
  loginButtonText?: string;
  registerButtonText?: string;
  showSocialLogin?: boolean;
  socialProviders?: {
    name: string;
    icon: React.ReactNode;
    onClick: () => void;
  }[];
  onLoginSubmit?: (data: { email: string; password: string }) => void;
  onRegisterSubmit?: (data: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    confirmPassword: string;
    address?: string;
    agreeToTerms: boolean;
  }) => void;
  showForgotPassword?: boolean;
  forgotPasswordUrl?: string;
  termsUrl?: string;
  privacyUrl?: string;
  showAddressField?: boolean;
  defaultTab?: "signin" | "register";
  cardClassName?: string;
  surface?: "default" | "glass";
  background?: "none" | "mesh" | "glow";
  image?: { src: string; alt: string; position?: "background"; overlay?: OOBImageOverlay };  // brand photo behind the card (card auto-switches to glass for contrast)
  tabsStyle?: "default" | "pills";
}

export function SimpleCenteredLoginForm({
  style,
  title = "Welcome back",
  subtitle = "Login to your Acme Inc account",
  loginButtonText = "Login",
  registerButtonText = "Create account",
  showSocialLogin = true,
  socialProviders = [],
  onLoginSubmit,
  onRegisterSubmit,
  showForgotPassword = true,
  forgotPasswordUrl = "#",
  termsUrl = "/terms",
  privacyUrl = "/privacy",
  showAddressField = true,
  defaultTab = "signin",
  cardClassName = "",
  surface = "default",
  background = "none",
  image,
  tabsStyle = "default",
}: SimpleCenteredLoginFormProps = {}) {
  const instanceId = React.useId();
  const fieldId = (name: string) => `${instanceId}-${name}`;
  const [loginData, setLoginData] = useState({
    email: "",
    password: "",
  });

  const [registerData, setRegisterData] = useState({
    fullName: "",
    username: "",
    email: "",
    password: "",
    confirmPassword: "",
    address: "",
    agreeToTerms: false,
  });

  const handleLoginChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setLoginData((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleRegisterChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setRegisterData((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
  };

  const handleLoginSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (onLoginSubmit) {
      onLoginSubmit(loginData);
    } else {
      console.log("Login submitted:", loginData);
    }
  };

  const handleRegisterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (onRegisterSubmit) {
      onRegisterSubmit(registerData);
    } else {
      console.log("Register submitted:", registerData);
    }
  };

  const inputClassName = surface === "glass"
    ? "input-on-neutral focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    : undefined;

  const tabsListClassName = cn(
    "grid w-full grid-cols-2 mb-6",
    tabsStyle === "pills" && "rounded-full bg-muted p-1"
  );
  const tabsTriggerClassName = tabsStyle === "pills"
    ? "rounded-full data-[state=active]:bg-background data-[state=active]:shadow-[var(--shadow-1)]"
    : undefined;

  const renderCard = (cardStyle?: OOBStyle) => (
    <Card className={cn("border-none shadow-lg", (surface === "glass" || image?.position === "background") && "surface-glass border-border/60 shadow-[var(--shadow-2)]", cardClassName)} style={cardStyle}>
      <CardContent className="pt-6 px-6 pb-6">
        <Tabs defaultValue={defaultTab} className="w-full">
          <TabsList className={tabsListClassName}>
            <TabsTrigger value="signin" className={tabsTriggerClassName}>Sign in</TabsTrigger>
            <TabsTrigger value="register" className={tabsTriggerClassName}>Create account</TabsTrigger>
          </TabsList>

          <TabsContent value="signin" className="space-y-4">
            <div className="text-center mb-4">
              <h3 className="text-2xl font-semibold">{title}</h3>
              <p className="text-sm text-muted-foreground mt-2">
                {subtitle}
              </p>
            </div>

            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={fieldId("login-email")}>Email</Label>
                <Input
                  id={fieldId("login-email")}
                  name="email"
                  type="email"
                  placeholder="m@example.com"
                  value={loginData.email}
                  onChange={handleLoginChange}
                  required
                  className={inputClassName}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor={fieldId("login-password")}>Password</Label>
                  {showForgotPassword && (
                    <Button
                      type="button"
                      variant="link"
                      className="px-0 text-sm h-auto text-primary"
                      onClick={() => window.location.href = forgotPasswordUrl}
                    >
                      Forgot your password?
                    </Button>
                  )}
                </div>
                <Input
                  id={fieldId("login-password")}
                  name="password"
                  type="password"
                  placeholder="••••••••"
                  value={loginData.password}
                  onChange={handleLoginChange}
                  required
                  className={inputClassName}
                />
              </div>

              <Button type="submit" className="w-full">
                {loginButtonText}
              </Button>
            </form>

            {showSocialLogin && socialProviders.length > 0 && (
              <>
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <Separator />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">
                  Or continue with
                </span>
              </div>
            </div>

            <div className={`grid gap-3 ${socialProviders.length === 3 ? 'grid-cols-3' : socialProviders.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {socialProviders.map((provider, index) => (
                <Button
                  key={index}
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={provider.onClick}
                  aria-label={provider.name}
                >
                  <span aria-hidden="true">{provider.icon}</span>
                </Button>
              ))}
            </div>

            <div className="text-center text-xs text-muted-foreground pt-2">
              By clicking continue, you agree to our{" "}
              <a href={termsUrl} className="underline hover:text-foreground">Terms of Service</a>
              {" "}and{" "}
              <a href={privacyUrl} className="underline hover:text-foreground">Privacy Policy</a>.
            </div>
              </>
            )}
          </TabsContent>

          <TabsContent value="register" className="space-y-4">
            <div className="text-center mb-4">
              <h3 className="text-2xl font-semibold">Create an account</h3>
              <p className="text-sm text-muted-foreground mt-2">
                Enter your information to get started
              </p>
            </div>

            <form onSubmit={handleRegisterSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={fieldId("fullName")}>Full Name *</Label>
                <div className="relative">
                  <User className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id={fieldId("fullName")}
                    name="fullName"
                    type="text"
                    placeholder="John Doe"
                    value={registerData.fullName}
                    onChange={handleRegisterChange}
                    className={cn("pl-10", inputClassName)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor={fieldId("username")}>Username *</Label>
                <div className="relative">
                  <User className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id={fieldId("username")}
                    name="username"
                    type="text"
                    placeholder="johndoe"
                    value={registerData.username}
                    onChange={handleRegisterChange}
                    className={cn("pl-10", inputClassName)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor={fieldId("register-email")}>Email *</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id={fieldId("register-email")}
                    name="email"
                    type="email"
                    placeholder="your@email.com"
                    value={registerData.email}
                    onChange={handleRegisterChange}
                    className={cn("pl-10", inputClassName)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor={fieldId("register-password")}>Password *</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id={fieldId("register-password")}
                    name="password"
                    type="password"
                    placeholder="••••••••"
                    value={registerData.password}
                    onChange={handleRegisterChange}
                    className={cn("pl-10", inputClassName)}
                    required
                  />
                </div>
                <p className="text-xs text-muted-foreground">Must be at least 8 characters</p>
              </div>

              <div className="space-y-2">
                <Label htmlFor={fieldId("confirmPassword")}>Confirm Password *</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id={fieldId("confirmPassword")}
                    name="confirmPassword"
                    type="password"
                    placeholder="••••••••"
                    value={registerData.confirmPassword}
                    onChange={handleRegisterChange}
                    className={cn("pl-10", inputClassName)}
                    required
                  />
                </div>
              </div>

              {showAddressField && (
              <div className="space-y-2">
                <Label htmlFor={fieldId("address")}>Address (Optional)</Label>
                <div className="relative">
                  <MapPin className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id={fieldId("address")}
                    name="address"
                    type="text"
                    placeholder="123 Main St, City, State"
                    value={registerData.address}
                    onChange={handleRegisterChange}
                    className={cn("pl-10", inputClassName)}
                  />
                </div>
              </div>
              )}

              <div className="flex items-start space-x-2">
                <Checkbox
                  id={fieldId("agreeToTerms")}
                  name="agreeToTerms"
                  checked={registerData.agreeToTerms}
                  onCheckedChange={(checked) =>
                    setRegisterData((prev) => ({ ...prev, agreeToTerms: checked as boolean }))
                  }
                  required
                />
                <Label htmlFor={fieldId("agreeToTerms")} className="text-sm font-normal cursor-pointer leading-tight">
                  I agree to the{" "}
                  <a href={termsUrl} className="text-primary hover:underline">terms and conditions</a>
                  {" "}and{" "}
                  <a href={privacyUrl} className="text-primary hover:underline">privacy policy</a>
                </Label>
              </div>

              <Button type="submit" className="w-full">{registerButtonText}</Button>
            </form>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );

  if (image?.position === "background") {
    return (
      <div className="relative w-full overflow-hidden flex items-center justify-center p-6 sm:p-10" style={style}>
        <img src={image.src} alt={image.alt} className="absolute inset-0 h-full w-full object-cover" />
        <div className={cn("absolute inset-0", overlayClass(image.overlay, { fallback: "scrim", strong: true }))} aria-hidden />
        <div className="relative w-full max-w-md">{renderCard()}</div>
      </div>
    );
  }

  if (background !== "none") {
    return (
      <div className="relative w-full" style={style}>
        <div className={cn(background === "mesh" && "bg-mesh", background === "glow" && "bg-glow", "absolute inset-0 -z-10")} aria-hidden="true" />
        {renderCard()}
      </div>
    );
  }

  return renderCard(style);
}

export default SimpleCenteredLoginForm;