import React, { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Checkbox } from "@/components/ui/checkbox";
import { User, Mail, Lock, MapPin } from "lucide-react";
import { cn, type OOBStyle } from "@/lib/utils";

interface LoginFormProps {
  style?: OOBStyle;
  title?: string;
  subtitle?: string;
  loginButtonText?: string;
  registerButtonText?: string;
  showSocialLogin?: boolean;
  socialProvider?: {
    name: string;
    icon: React.ReactNode;
    onClick: () => void;
  };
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
  surface?: "default" | "glass";
  socialStyle?: "icon" | "pill";
}

export function LoginForm({
  style,
  title = "Login to your account",
  subtitle = "Enter your email below to login to your account",
  loginButtonText = "Login",
  registerButtonText = "Create account",
  showSocialLogin = true,
  socialProvider,
  onLoginSubmit,
  onRegisterSubmit,
  showForgotPassword = true,
  forgotPasswordUrl = "#",
  termsUrl = "/terms",
  privacyUrl = "/privacy",
  showAddressField = true,
  defaultTab = "signin",
  surface = "default",
  socialStyle = "icon",
}: LoginFormProps = {}) {
  const instanceId = React.useId();
  const fieldId = (name: string) => `${instanceId}-${name}`;
  const [activeTab, setActiveTab] = useState<"signin" | "register">(defaultTab);
  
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

  const socialButtonClassName = cn(
    "w-full",
    socialStyle === "pill" && "rounded-full border-border bg-muted text-foreground shadow-none transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)] hover:bg-muted"
  );

  const handleSocialLogin = () => {
    if (socialProvider?.onClick) {
      socialProvider.onClick();
    } else {
      console.log("Social login clicked");
    }
  };

  return (
    <div className={cn("w-full", surface === "glass" && "surface-glass rounded-[var(--radius-lg)] border-border/60 p-6 shadow-[var(--shadow-2)]")} style={style}>
      <div className="mb-8">
        <h1 className="text-3xl font-semibold mb-2">{title}</h1>
        <p className="text-sm text-muted-foreground">
          {subtitle}
        </p>
      </div>

      {activeTab === "signin" ? (
          <div className="space-y-4">
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={fieldId("email")}>Email</Label>
                <Input
                  id={fieldId("email")}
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
                  <Label htmlFor={fieldId("password")}>Password</Label>
                  {showForgotPassword && (
                    <Button
                      type="button"
                      variant="link"
                      className="px-0 text-sm h-auto"
                      onClick={() => window.location.href = forgotPasswordUrl}
                    >
                      Forgot your password?
                    </Button>
                  )}
                </div>
                <Input
                  id={fieldId("password")}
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

            {showSocialLogin && (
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

                <Button
                  type="button"
                  variant="outline"
                  className={socialButtonClassName}
                  onClick={handleSocialLogin}
                >
                  {socialProvider?.icon || (
                    <svg className="mr-2 h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/>
                    </svg>
                  )}
                  {socialProvider?.name || "Login with GitHub"}
                </Button>
              </>
            )}

            <div className="text-center text-sm text-muted-foreground">
              Don't have an account?{" "}
              <Button
                type="button"
                variant="link"
                className="px-1 h-auto"
                onClick={() => setActiveTab("register")}
              >
                Sign up
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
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

              <Button type="submit" className="w-full">
                {registerButtonText}
              </Button>
            </form>

            <div className="text-center text-sm text-muted-foreground">
              Already have an account?{" "}
              <Button
                type="button"
                variant="link"
                className="px-1 h-auto"
                onClick={() => setActiveTab("signin")}
              >
                Sign in
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default LoginForm;