package feature_test

import (
	"bytes"
	"encoding/json/v2"
	"fmt"
	"testing"

	"app/database/factories"
	"app/tests"
)

func TestUserKeepsSessionCredentialsOutOfJSON(t *testing.T) {
	client := tests.New(t)
	user := client.Create(factories.User)

	if user.AuthIdentifier() != fmt.Sprint(user.ID) {
		t.Error("session identifier changed")
	}
	if user.AuthPassword() != user.Password {
		t.Error("expected the stored password hash")
	}
	if user.AuthRememberToken() != "" {
		t.Error("expected an empty remember token")
	}

	user.RememberToken = new("test-remember-token")
	if user.AuthRememberToken() != *user.RememberToken {
		t.Error("expected the stored remember token")
	}

	data, err := json.Marshal(user)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte(user.Password)) || bytes.Contains(data, []byte(*user.RememberToken)) {
		t.Error("session credentials leaked into JSON")
	}
}
